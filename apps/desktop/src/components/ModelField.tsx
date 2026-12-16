import { ArrowClockwiseIcon } from '@getnothing/icons';
import { useEffect, useId, useState } from 'react';

import { type AgentKind, api, logFailure } from '@/lib/api';

import { IconButton, Input } from './ui';

/** The agents whose CLI lists its models (`opencode models`, `kilo models`). */
export const LISTS_MODELS: AgentKind[] = ['opencode', 'kilo'];

/** What a model field suggests for each agent when its CLI lists none. */
const HINTS: Partial<Record<AgentKind, string>> = {
  claude: 'opus, sonnet…',
  codex: 'gpt-5.5…',
  opencode: 'provider/model',
  kilo: 'kilo/kilo-auto/free',
};

/**
 * A model for an agent, typed or picked. OpenCode and Kilo suggest what their CLI lists (`provider/model`, the custom
 * providers of the user's config included, so an internal LLM shows up; in a project, `projectId`, its own
 * `opencode.json` or `kilo.json` too); any other text goes too. Saved when the field is left or on Enter; empty is the
 * agent's own model.
 */
export function ModelField({
  kind,
  value,
  onSave,
  label = 'Model',
  placeholder,
  className = 'w-56',
  projectId = null,
}: {
  kind: AgentKind;
  /** The project whose folder the CLI lists its models in: its own config's providers show too. */
  projectId?: string | null;
  value: string | null | undefined;
  onSave: (model: string | null) => void;
  label?: string;
  placeholder?: string;
  className?: string;
}) {
  const current = value ?? '';
  const [text, setText] = useState(current);
  useEffect(() => setText(current), [current]);
  const listId = useId();
  const lists = LISTS_MODELS.includes(kind);
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  function load(refresh: boolean) {
    setLoading(true);
    api
      .agentModels(kind, refresh, projectId)
      .then(setModels, logFailure(`Couldn’t list ${kind}’s models`))
      .finally(() => setLoading(false));
  }
  useEffect(() => {
    setModels([]);
    if (!lists) return;
    let live = true;
    api.agentModels(kind, false, projectId).then(
      (list) => live && setModels(list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [kind, lists, projectId]);
  return (
    <span className="flex items-center gap-1">
      <Input
        aria-label={label}
        value={text}
        list={lists ? listId : undefined}
        placeholder={placeholder ?? HINTS[kind] ?? 'The agent’s own'}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== current && onSave(text.trim() || null)}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className={`${className} font-mono text-xs`}
      />
      {lists && (
        <>
          <datalist id={listId}>
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <IconButton
            label={models.length ? `List the models again (${models.length})` : 'List the models'}
            onClick={() => load(true)}
            disabled={loading}
          >
            <ArrowClockwiseIcon className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
          </IconButton>
        </>
      )}
    </span>
  );
}
