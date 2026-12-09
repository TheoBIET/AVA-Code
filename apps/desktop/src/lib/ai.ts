import { indentUnit } from '@codemirror/language';
import { useEffect, useState } from 'react';

import { type AiProvider, type AiProviderId, api } from './api';
import { AUTOCOMPLETE_KEY, useSettingValue } from './appearance';
import type { GhostSource } from './ghostText';

/** The provider for everything AI in the Code tab: Cursor unless the person picks another. */
export const AI_PROVIDER_KEY = 'ai.provider';
export const AI_FALLBACK_KEY = 'ai.fallbackProvider';
/** Off by default: a provider that cannot do something never silently hands it to another. */
export const AI_AUTO_FALLBACK_KEY = 'ai.autoFallback';
/** Ghost text from a provider other than the default one, explicitly ('auto': the default's, then the fallback's). */
export const AI_COMPLETION_PROVIDER_KEY = 'ai.completionProvider';
export const AI_COMPLETION_KEY = 'ai.inlineCompletion.enabled';
export const AI_COMPLETION_DELAY_KEY = 'ai.inlineCompletion.delay';
export const AI_COMPLETION_TIMEOUT_KEY = 'ai.inlineCompletion.timeout';
export const AI_EDIT_KEY = 'ai.inlineEdit.enabled';

export const DEFAULT_PROVIDER: AiProviderId = 'cursor';
export const DEFAULT_FALLBACK: AiProviderId = 'github-copilot';
export const DEFAULT_DELAY = 350;
export const DEFAULT_TIMEOUT = 5000;

const IDS: AiProviderId[] = ['cursor', 'github-copilot', 'claude', 'codex', 'ollama'];

export function providerId(value: unknown, fallback: AiProviderId): AiProviderId {
  return IDS.find((id) => id === value) ?? fallback;
}

function count(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

let providers: AiProvider[] | null = null;
let loading: Promise<AiProvider[]> | null = null;

/** The providers and what each can do, as the backend lists them (read once). */
export function useAiProviders(): AiProvider[] | null {
  const [list, setList] = useState(providers);
  useEffect(() => {
    if (providers) return;
    loading ??= api.aiProviders().then((all) => (providers = all));
    void loading.then(setList, () => {});
  }, []);
  return list;
}

export type AiChoice = {
  provider: AiProviderId;
  name: string;
  /** Taken from the fallback provider, because the default one cannot do it. */
  fallback: boolean;
};

export type AiSettings = {
  provider: AiProviderId;
  fallbackProvider: AiProviderId;
  autoFallback: boolean;
  /** Where ghost text comes from; null: none (off, or no provider that can). */
  completion: AiChoice | null;
  /** The Ollama model, when ghost text comes from Ollama. */
  ollamaModel: string;
  /** Ctrl+K's providers in the order to try them; empty: off or none that can. */
  edit: AiChoice[];
  delay: number;
  timeout: number;
};

/** The AI settings as they apply, and which provider does what, by capability. */
export function useAiSettings(): AiSettings {
  const all = useAiProviders();
  const provider = providerId(useSettingValue(AI_PROVIDER_KEY), DEFAULT_PROVIDER);
  const fallbackProvider = providerId(useSettingValue(AI_FALLBACK_KEY), DEFAULT_FALLBACK);
  const autoFallback = useSettingValue(AI_AUTO_FALLBACK_KEY) === true;
  const completionOn = useSettingValue(AI_COMPLETION_KEY) !== false;
  const editOn = useSettingValue(AI_EDIT_KEY) !== false;
  const explicit = useSettingValue(AI_COMPLETION_PROVIDER_KEY);
  const ollama = useSettingValue(AUTOCOMPLETE_KEY);
  const ollamaModel = typeof ollama === 'string' ? ollama.trim() : '';
  const delay = count(useSettingValue(AI_COMPLETION_DELAY_KEY), DEFAULT_DELAY, 50, 3000);
  const timeout = count(useSettingValue(AI_COMPLETION_TIMEOUT_KEY), DEFAULT_TIMEOUT, 500, 30000);

  const find = (id: AiProviderId) => all?.find((p) => p.id === id);
  const can = (id: AiProviderId, what: 'inlineCompletion' | 'inlineEditing') =>
    find(id)?.capabilities[what] === true && (id !== 'ollama' || ollamaModel !== '');
  const choice = (id: AiProviderId, fallback: boolean): AiChoice => ({
    provider: id,
    name: find(id)?.name ?? id,
    fallback,
  });

  let completion: AiChoice | null = null;
  if (completionOn && all) {
    const chosen = providerId(explicit, provider);
    if (explicit !== undefined && explicit !== 'auto' && can(chosen, 'inlineCompletion'))
      completion = choice(chosen, false);
    else if (can(provider, 'inlineCompletion')) completion = choice(provider, false);
    else if (autoFallback && can(fallbackProvider, 'inlineCompletion')) completion = choice(fallbackProvider, true);
    // A local model the person set up is theirs: nothing leaves the Mac.
    else if (ollamaModel) completion = choice('ollama', false);
  }

  const edit: AiChoice[] = [];
  if (editOn && all) {
    if (can(provider, 'inlineEditing')) edit.push(choice(provider, false));
    if (autoFallback && fallbackProvider !== provider && can(fallbackProvider, 'inlineEditing'))
      edit.push(choice(fallbackProvider, true));
  }

  return { provider, fallbackProvider, autoFallback, completion, ollamaModel, edit, delay, timeout };
}

/** Ghost text for a file of the project, from the provider the settings pick; none when there is none. */
export function ghostSource(settings: AiSettings, projectId: string, path: string): GhostSource | undefined {
  const { completion, delay, timeout, ollamaModel } = settings;
  if (completion?.provider === 'ollama') {
    return {
      delay,
      suggest: async (state, pos) => {
        const text = await api.codeComplete(ollamaModel, state.sliceDoc(0, pos), state.sliceDoc(pos));
        return text ? [{ from: pos, to: pos, text }] : [];
      },
    };
  }
  if (completion?.provider !== 'github-copilot') return undefined;
  return {
    delay,
    suggest: async (state, pos, invoked) => {
      const line = state.doc.lineAt(pos);
      const items = await api.copilotComplete(projectId, path, state.doc.toString(), line.number - 1, pos - line.from, {
        tabSize: state.tabSize,
        insertSpaces: !state.facet(indentUnit).includes('\t'),
        invoked,
        timeoutMs: timeout,
      });
      const offset = (p: { line: number; character: number } | undefined, fallback: number) => {
        if (!p || p.line + 1 > state.doc.lines) return fallback;
        const at = state.doc.line(p.line + 1);
        return Math.min(at.to, at.from + p.character);
      };
      return items.map((item) => ({
        from: offset(item.range?.start, pos),
        to: offset(item.range?.end, pos),
        // Copilot writes \n; a file with \r\n gets its own line breaks back from CodeMirror.
        text: item.insertText.replace(/\r\n/g, '\n'),
        item,
      }));
    },
    onShow: (s) => void api.copilotFeedback(s.item, false).catch(() => {}),
    onAccept: (s) => void api.copilotFeedback(s.item, true).catch(() => {}),
  };
}
