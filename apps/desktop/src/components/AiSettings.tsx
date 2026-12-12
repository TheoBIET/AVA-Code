import { openUrl } from '@tauri-apps/plugin-opener';
import { useEffect, useState } from 'react';

import {
  AI_AUTO_FALLBACK_KEY,
  AI_COMPLETION_DELAY_KEY,
  AI_COMPLETION_KEY,
  AI_COMPLETION_PROVIDER_KEY,
  AI_COMPLETION_TIMEOUT_KEY,
  AI_EDIT_KEY,
  AI_FALLBACK_KEY,
  AI_PROVIDER_KEY,
  useAiProviders,
  useAiSettings,
} from '@/lib/ai';
import {
  type AiCapabilities,
  type AiProvider,
  type AiProviderId,
  type AiProviderStatus,
  type CopilotDeviceCode,
  api,
  errorMessage,
} from '@/lib/api';
import { AUTOCOMPLETE_KEY, useSettingValue } from '@/lib/appearance';
import { GitHubCopilotIcon, OllamaIcon } from '@/lib/brandIcons';
import { optimistic } from '@/lib/optimistic';
import { keyLabel, MACHINE } from '@/lib/platform';

import { ProviderIcon } from './ProviderIcon';
import {
  Card,
  type Choice,
  Choices,
  FieldSelect,
  Keys,
  NumberSetting,
  Row,
  Section,
  TextSetting,
  Toggle,
  save,
} from './SettingsParts';
import { Button } from './ui';

const CAPABILITIES: [keyof AiCapabilities, string][] = [
  ['inlineCompletion', 'Tab completion'],
  ['cycling', 'Several suggestions'],
  ['inlineEditing', 'Inline edit'],
  ['multiFileEditing', 'Multi-file edits'],
  ['chat', 'Chat'],
  ['codeActions', 'Code actions'],
];

/** The providers that can be the main one: Ollama only does Tab completion. */
const DEFAULTS: AiProviderId[] = ['cursor', 'github-copilot', 'claude', 'codex'];

/** A provider's logo: Cursor, Claude and OpenAI from the agents' marks, Copilot's and Ollama's own. */
function ProviderLogo({ id }: { id: AiProviderId }) {
  if (id === 'github-copilot') return <GitHubCopilotIcon className="size-[18px]" />;
  if (id === 'ollama') return <OllamaIcon className="size-[18px]" />;
  return <ProviderIcon kind={id} className={`size-[18px] ${id === 'codex' ? 'text-series-codex' : ''}`} />;
}

function Capabilities({ provider }: { provider: AiProvider }) {
  return (
    <span className="mt-1.5 flex flex-wrap gap-1">
      {CAPABILITIES.filter(([key]) => provider.capabilities[key]).map(([key, label]) => (
        <span key={key} className="rounded border border-border px-1.5 py-px text-[11px] text-muted">
          {label}
        </span>
      ))}
    </span>
  );
}

function useStatus(id: AiProviderId) {
  const [status, setStatus] = useState<AiProviderStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () =>
    api.aiProviderStatus(id).then(
      (s) => {
        setStatus(s);
        setError(null);
        return s;
      },
      (e: unknown) => {
        setError(errorMessage(e));
        return null;
      },
    );
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per provider
  }, [id]);
  return { status, error, refresh };
}

/** A provider's account: installed, signed in as whom, and the buttons to change it. */
function Account({ provider }: { provider: AiProvider }) {
  const { status, error, refresh } = useStatus(provider.id);
  const [busy, setBusy] = useState<string | null>(null);
  const [code, setCode] = useState<CopilotDeviceCode | null>(null);
  const copilot = provider.id === 'github-copilot';

  /** Runs `work` with `label` on the button; a failure says why in a toast whose Retry runs it again. */
  async function act(label: string, work: () => Promise<unknown>, failure: string) {
    setBusy(label);
    await optimistic({ call: work, commit: () => void refresh(), rollback: () => void refresh(), error: failure });
    setBusy(null);
  }

  async function signIn() {
    if (!copilot) {
      // Cursor's CLI opens its page and waits: the account shows once it is done.
      await act(
        'Waiting for Cursor…',
        async () => {
          await api.aiSignIn('cursor');
          for (let i = 0; i < 60; i++) {
            await new Promise((r) => setTimeout(r, 3000));
            if ((await api.aiProviderStatus('cursor')).signedIn) return;
          }
        },
        'Couldn’t sign in to Cursor',
      );
      return;
    }
    await act('Starting…', async () => setCode(await api.aiSignIn('github-copilot')), 'Couldn’t sign in to GitHub');
  }

  async function finish(device: CopilotDeviceCode) {
    await navigator.clipboard.writeText(device.userCode).catch(() => {});
    await act(
      'Waiting for GitHub…',
      async () => {
        await api.copilotFinishSignIn(device.command);
        setCode(null);
      },
      'Couldn’t sign in to GitHub',
    );
  }

  const line = statusLine(status, error, copilot);

  return (
    <div className="flex flex-col gap-2 border-b border-border py-3.5 last:border-b-0">
      <div className="flex items-center gap-3">
        <span className="grid size-8 shrink-0 place-items-center bg-hover squircle">
          <ProviderLogo id={provider.id} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium">{provider.name}</span>
          <span className={`text-xs ${status?.signedIn ? 'text-success' : 'text-muted'}`}>{busy ?? line}</span>
        </div>
        {status && !status.installed && copilot && (
          <Button
            variant="primary"
            disabled={busy !== null}
            onClick={() => void act('Installing…', api.copilotInstall, 'Couldn’t install Copilot')}
          >
            Install
          </Button>
        )}
        {status && !status.installed && !copilot && (
          <Button onClick={() => void openUrl('https://cursor.com/cli')}>Get the CLI</Button>
        )}
        {status?.installed && !status.signedIn && !code && (
          <Button variant="primary" disabled={busy !== null} onClick={() => void signIn()}>
            Sign in
          </Button>
        )}
        {status?.installed && status.signedIn && (
          <Button
            variant="ghost"
            disabled={busy !== null}
            onClick={() => void act('Signing out…', () => api.aiSignOut(provider.id), 'Couldn’t sign out')}
          >
            Sign out
          </Button>
        )}
      </div>
      {code && (
        <div className="flex items-center gap-3 rounded-md border border-border bg-window px-3 py-2">
          <span className="font-mono text-[15px] font-semibold tracking-widest">{code.userCode}</span>
          <span className="flex-1 text-xs text-muted">Enter this code on GitHub to let AVA use your Copilot plan.</span>
          <Button variant="primary" disabled={busy !== null} onClick={() => void finish(code)}>
            Copy and open GitHub
          </Button>
        </div>
      )}
      {(error ?? status?.error) && <p className="text-xs text-danger">{error ?? status?.error}</p>}
    </div>
  );
}

function statusLine(status: AiProviderStatus | null, error: string | null, copilot: boolean): string | null {
  if (!status) {
    if (error) return null;
    return copilot ? 'Starting Copilot’s language server…' : 'Checking…';
  }
  if (!status.installed) {
    return copilot
      ? 'The Copilot language server is not installed.'
      : 'The Cursor CLI (cursor-agent) is not installed.';
  }
  return status.signedIn ? `Signed in as ${status.account ?? 'you'}` : 'Signed out';
}

/**
 * Settings › AI completion: Tab completion and inline edit (Ctrl+K) in the Code tab, the provider behind them (Cursor
 * by default), its accounts, and what leaves the Mac. All in settings.json under `ai.*`.
 */
export function AiSettings() {
  const providers = useAiProviders();
  const ai = useAiSettings();
  const completionOn = useSettingValue(AI_COMPLETION_KEY) !== false;
  const editOn = useSettingValue(AI_EDIT_KEY) !== false;
  const explicit = useSettingValue(AI_COMPLETION_PROVIDER_KEY);
  const ollama = useSettingValue(AUTOCOMPLETE_KEY);
  if (!providers) return null;
  const byId = (id: AiProviderId) => providers.find((p) => p.id === id);
  const current = byId(ai.provider);
  const completers = providers.filter((p) => p.capabilities.inlineCompletion);

  const name = current?.name ?? ai.provider;
  let completionLine = `${name} has no Tab completion. Pick GitHub Copilot or Ollama below, or turn on the backup provider.`;
  if (!completionOn) completionLine = 'Off.';
  else if (ai.completion)
    completionLine = `Suggestions come from ${ai.completion.name}${ai.completion.fallback ? ' (the backup provider)' : ''}.`;
  let editLine = `${name} cannot edit inline.`;
  if (!editOn) editLine = 'Off.';
  else if (ai.edit.length) editLine = `Runs on ${ai.edit.map((c) => c.name).join(', then ')}.`;

  const options: Choice<AiProviderId>[] = DEFAULTS.flatMap((id) => {
    const provider = byId(id);
    if (!provider) return [];
    return [
      {
        id,
        label: provider.name,
        badge: id === 'cursor' ? 'Default' : undefined,
        icon: <ProviderLogo id={id} />,
        detail: provider.detail,
        extra: <Capabilities provider={provider} />,
      },
    ];
  });

  return (
    <>
      <Section
        title="Tab completion"
        detail="Grey suggestions appear as you type in the Code tab. Press Tab to accept one."
      >
        <Card>
          <Row label="Tab completion" detail={completionLine}>
            <Toggle
              label="Tab completion"
              on={completionOn}
              onChange={(on) => save(AI_COMPLETION_KEY, on ? null : false)}
            />
          </Row>
          {completionOn && (
            <>
              <Row
                label="Suggestions from"
                detail="Automatic uses the main provider, then the backup provider if it is on, then Ollama."
              >
                <FieldSelect
                  aria-label="Suggestions from"
                  value={typeof explicit === 'string' ? explicit : 'auto'}
                  onChange={(e) => save(AI_COMPLETION_PROVIDER_KEY, e.target.value === 'auto' ? null : e.target.value)}
                >
                  <option value="auto">Automatic</option>
                  {completers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </FieldSelect>
              </Row>
              <Row label="Delay" detail="How long you pause typing before AVA asks for a suggestion.">
                <NumberSetting settingKey={AI_COMPLETION_DELAY_KEY} value={ai.delay} label="Delay" unit="ms" />
              </Row>
              <Row label="Timeout" detail="Suggestions that take longer are dropped.">
                <NumberSetting settingKey={AI_COMPLETION_TIMEOUT_KEY} value={ai.timeout} label="Timeout" unit="ms" />
              </Row>
              <Row
                label="Ollama model"
                detail={`A local model for completions that never leave your ${MACHINE}. Get one with ollama pull qwen2.5-coder:1.5b.`}
              >
                <TextSetting
                  settingKey={AUTOCOMPLETE_KEY}
                  value={ollama}
                  label="Ollama model"
                  placeholder="qwen2.5-coder:1.5b"
                />
              </Row>
              <Row label="Keys">
                <span className="flex max-w-80 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[13px] text-muted">
                  <span className="flex items-center gap-1.5">
                    <Keys keys="Tab" /> accept
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Keys keys="Esc" /> dismiss
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Keys keys="⌥[" />
                    <Keys keys="⌥]" /> previous, next
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Keys keys={'⌥\\'} /> ask now
                  </span>
                </span>
              </Row>
            </>
          )}
        </Card>
      </Section>

      <Section
        title="Inline edit (Ctrl+K)"
        detail={keyLabel(
          'Select code, press Ctrl+K and describe the change. The result shows as a diff: ↵ accepts, ⌘↵ tries again, Esc rejects. ⌘Z undoes an accepted edit.',
        )}
      >
        <Card>
          <Row label="Inline edit (Ctrl+K)" detail={editLine}>
            <Toggle label="Inline edit (Ctrl+K)" on={editOn} onChange={(on) => save(AI_EDIT_KEY, on ? null : false)} />
          </Row>
        </Card>
      </Section>

      <Section
        title="Provider"
        wide
        detail="Tab completion and inline edit run on your own subscription, through each provider's official tools. You don't need an API key, and AVA stores no token."
      >
        <Choices
          label="Main provider"
          value={ai.provider}
          options={options}
          onChange={(id) => save(AI_PROVIDER_KEY, id === 'cursor' ? null : id)}
        />
        <Card>
          <Row
            label="Backup provider"
            detail="Used when the main provider can't do something (Cursor has no Tab completion) or fails. Off means nothing is ever sent to another provider."
          >
            <FieldSelect
              aria-label="Backup provider"
              value={ai.fallbackProvider}
              onChange={(e) => save(AI_FALLBACK_KEY, e.target.value === 'github-copilot' ? null : e.target.value)}
            >
              {DEFAULTS.filter((id) => id !== ai.provider).map((id) => (
                <option key={id} value={id}>
                  {byId(id)?.name ?? id}
                </option>
              ))}
            </FieldSelect>
            <Toggle
              label="Backup provider"
              on={ai.autoFallback}
              onChange={(on) => save(AI_AUTO_FALLBACK_KEY, on || null)}
            />
          </Row>
        </Card>
      </Section>

      <Section
        title="Accounts"
        detail="Sign in with your own accounts, in your browser. Claude Code and Codex use the accounts in Agents."
      >
        <Card>
          {(['cursor', 'github-copilot'] as const).map((id) => {
            const provider = byId(id);
            return provider ? <Account key={id} provider={provider} /> : null;
          })}
        </Card>
      </Section>

      <Section title={`What leaves your ${MACHINE}`}>
        <ul className="flex flex-col gap-1.5 text-[13px] text-muted">
          {providers.map((p) => (
            <li key={p.id}>
              <span className="font-medium text-foreground">{p.name}</span>: {p.sends}
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
