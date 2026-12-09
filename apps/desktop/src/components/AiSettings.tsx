import { openUrl } from '@tauri-apps/plugin-opener';
import { type ReactNode, useEffect, useState } from 'react';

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
import { AUTOCOMPLETE_KEY, setSetting, useSettingValue } from '@/lib/appearance';

import { Row, Toggle } from './AppearanceSettings';
import { Field } from './CommitSettings';
import { Button, Input, Select } from './ui';

const CAPABILITIES: [keyof AiCapabilities, string][] = [
  ['inlineCompletion', 'Ghost text'],
  ['fillInMiddle', 'Fill in the middle'],
  ['cycling', 'Several suggestions'],
  ['inlineEditing', 'Ctrl+K'],
  ['streaming', 'Streaming'],
  ['multiFileEditing', 'Multi-file edits'],
  ['chat', 'Chat'],
  ['codeActions', 'Code actions'],
];

/** The providers Ctrl+K and the default can be: Ollama only writes ghost text. */
const DEFAULTS: AiProviderId[] = ['cursor', 'github-copilot', 'claude', 'codex'];

function Section({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-[15px] font-semibold">{title}</h3>
        {detail && <p className="max-w-[65ch] text-muted">{detail}</p>}
      </div>
      {children}
    </section>
  );
}

function Capabilities({ provider }: { provider: AiProvider }) {
  return (
    <div className="flex flex-wrap gap-1">
      {CAPABILITIES.filter(([key]) => provider.capabilities[key]).map(([key, label]) => (
        <span key={key} className="rounded border border-border px-1.5 py-px text-[11px] text-muted">
          {label}
        </span>
      ))}
    </div>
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
  return { status, error, refresh, setError };
}

/** A provider's account: installed, signed in as whom, and the buttons to change it. */
function Account({ provider }: { provider: AiProvider }) {
  const { status, error, refresh, setError } = useStatus(provider.id);
  const [busy, setBusy] = useState<string | null>(null);
  const [code, setCode] = useState<CopilotDeviceCode | null>(null);
  const copilot = provider.id === 'github-copilot';

  async function act(label: string, work: () => Promise<unknown>) {
    setBusy(label);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    }
    await refresh();
    setBusy(null);
  }

  async function signIn() {
    if (!copilot) {
      // Cursor's CLI opens its page and waits: the account shows once it is done.
      await act('Waiting for Cursor…', async () => {
        await api.aiSignIn('cursor');
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => setTimeout(r, 3000));
          if ((await api.aiProviderStatus('cursor')).signedIn) return;
        }
      });
      return;
    }
    await act('Starting…', async () => setCode(await api.aiSignIn('github-copilot')));
  }

  async function finish(device: CopilotDeviceCode) {
    await navigator.clipboard.writeText(device.userCode).catch(() => {});
    await act('Waiting for GitHub…', async () => {
      await api.copilotFinishSignIn(device.command);
      setCode(null);
    });
  }

  const line = statusLine(status, error, copilot);

  return (
    <div className="flex flex-col gap-2 border-b border-border py-3.5 last:border-b-0">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium">{provider.name}</span>
          <span className={`text-xs ${status?.signedIn ? 'text-success' : 'text-muted'}`}>{busy ?? line}</span>
        </div>
        {status && !status.installed && copilot && (
          <Button
            variant="primary"
            disabled={busy !== null}
            onClick={() => void act('Installing…', api.copilotInstall)}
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
            onClick={() => void act('Signing out…', () => api.aiSignOut(provider.id))}
          >
            Sign out
          </Button>
        )}
      </div>
      {code && (
        <div className="flex items-center gap-3 rounded-md border border-border bg-window px-3 py-2">
          <span className="font-mono text-[15px] font-semibold tracking-widest">{code.userCode}</span>
          <span className="flex-1 text-xs text-muted">Enter this code on GitHub to let AVA Code use your Copilot.</span>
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
    return copilot ? 'Its language server is not installed.' : 'Cursor’s CLI, cursor-agent, is not installed.';
  }
  return status.signedIn ? `Signed in as ${status.account ?? 'you'}` : 'Signed out';
}

function NumberSetting({ settingKey, value, label }: { settingKey: string; value: number; label: string }) {
  return (
    <Input
      key={value}
      type="number"
      aria-label={label}
      defaultValue={value}
      onBlur={(e) => {
        const next = Number(e.target.value);
        void setSetting(settingKey, Number.isFinite(next) && next > 0 ? next : null);
      }}
      className="w-24 text-right"
    />
  );
}

/**
 * Settings → AI: the provider of the Code tab's ghost text and Ctrl+K (Cursor by default), its accounts, what each one
 * can do, and what leaves the Mac. All in settings.json under `ai.*`.
 */
export function AiSettings() {
  const providers = useAiProviders();
  const ai = useAiSettings();
  const completionOn = useSettingValue(AI_COMPLETION_KEY) !== false;
  const editOn = useSettingValue(AI_EDIT_KEY) !== false;
  const explicit = useSettingValue(AI_COMPLETION_PROVIDER_KEY);
  const set = (key: string, value: unknown) => void setSetting(key, value);
  if (!providers) return null;
  const byId = (id: AiProviderId) => providers.find((p) => p.id === id);
  const current = byId(ai.provider);
  const ghostProviders = providers.filter((p) => p.capabilities.inlineCompletion);

  const name = current?.name ?? ai.provider;
  let completionLine = `None: ${name} writes no ghost text. Pick GitHub Copilot below, or turn on the fallback.`;
  if (!completionOn) completionLine = 'Off.';
  else if (ai.completion)
    completionLine = `From ${ai.completion.name}${ai.completion.fallback ? ', the fallback' : ''}.`;
  let editLine = `None: ${name} cannot edit inline.`;
  if (!editOn) editLine = 'Off.';
  else if (ai.edit.length) editLine = `By ${ai.edit.map((c) => c.name).join(', then ')}.`;

  return (
    <>
      <Section
        title="Provider"
        detail="Ghost text and Ctrl+K in the Code tab come from your own subscription, through each provider's official tools: no API key to buy. AVA Code stores no token; each provider's own tool keeps its sign-in."
      >
        <div role="radiogroup" aria-label="Default provider" className="grid grid-cols-2 gap-2">
          {DEFAULTS.map((id) => {
            const provider = byId(id);
            if (!provider) return null;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={ai.provider === id}
                onClick={() => set(AI_PROVIDER_KEY, id === 'cursor' ? null : id)}
                className="flex flex-col gap-1.5 rounded-lg border border-border p-3 text-left hover:border-border-strong aria-checked:border-accent aria-checked:bg-accent/6"
              >
                <span className="font-medium">
                  {provider.name}
                  {id === 'cursor' && <span className="ml-1.5 text-xs font-normal text-faint">default</span>}
                </span>
                <span className="text-xs leading-snug text-muted">{provider.detail}</span>
                <Capabilities provider={provider} />
              </button>
            );
          })}
        </div>
        <div className="rounded-lg border border-border px-4">
          <Row
            label="Fall back automatically"
            detail="When the provider cannot do something (Cursor's ghost text) or fails, use the fallback. Off: nothing is ever sent to another provider without your say."
          >
            <Select
              aria-label="Fallback provider"
              value={ai.fallbackProvider}
              onChange={(e) => set(AI_FALLBACK_KEY, e.target.value === 'github-copilot' ? null : e.target.value)}
            >
              {DEFAULTS.filter((id) => id !== ai.provider).map((id) => (
                <option key={id} value={id}>
                  {byId(id)?.name ?? id}
                </option>
              ))}
            </Select>
            <Toggle
              label="Fall back automatically"
              on={ai.autoFallback}
              onChange={(on) => set(AI_AUTO_FALLBACK_KEY, on || null)}
            />
          </Row>
        </div>
      </Section>

      <Section title="Accounts" detail="Signed in with your own accounts, in your browser.">
        <div className="rounded-lg border border-border px-4">
          {(['cursor', 'github-copilot'] as const).map((id) => {
            const provider = byId(id);
            return provider ? <Account key={id} provider={provider} /> : null;
          })}
        </div>
      </Section>

      <Section title="Ghost text" detail="Suggestions in grey as you type in the Code tab.">
        <div className="rounded-lg border border-border px-4">
          <Row label="Ghost text" detail={completionLine}>
            <Toggle label="Ghost text" on={completionOn} onChange={(on) => set(AI_COMPLETION_KEY, on ? null : false)} />
          </Row>
          <Row
            label="Comes from"
            detail="Automatic: the provider's, then the fallback's when it is on, then the Ollama model below."
          >
            <Select
              aria-label="Ghost text comes from"
              value={typeof explicit === 'string' ? explicit : 'auto'}
              onChange={(e) => set(AI_COMPLETION_PROVIDER_KEY, e.target.value === 'auto' ? null : e.target.value)}
            >
              <option value="auto">Automatic</option>
              {ghostProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Row>
          <Row label="Delay" detail="Milliseconds of pause in typing before asking.">
            <NumberSetting settingKey={AI_COMPLETION_DELAY_KEY} value={ai.delay} label="Delay" />
          </Row>
          <Row label="Longest wait" detail="Milliseconds: a slower suggestion is dropped.">
            <NumberSetting settingKey={AI_COMPLETION_TIMEOUT_KEY} value={ai.timeout} label="Longest wait" />
          </Row>
          <Row label="Keys" detail="Tab takes the suggestion, Escape drops it, ⌥] and ⌥[ go through several, ⌥\ asks.">
            <span />
          </Row>
        </div>
        <Field
          label="Ollama model"
          detail="A model on this Mac, for ghost text with nothing sent anywhere, e.g. qwen2.5-coder:1.5b (ollama pull qwen2.5-coder:1.5b)."
          settingKey={AUTOCOMPLETE_KEY}
          placeholder="qwen2.5-coder:1.5b"
        />
      </Section>

      <Section
        title="Ctrl+K"
        detail="Select code (or place the cursor), press Ctrl+K and say what to change: the answer shows as a diff to accept (↵ or Tab), write again (⌘↵) or reject (Esc). Accepted, it is one change ⌘Z undoes."
      >
        <div className="rounded-lg border border-border px-4">
          <Row label="Ctrl+K" detail={editLine}>
            <Toggle label="Ctrl+K" on={editOn} onChange={(on) => set(AI_EDIT_KEY, on ? null : false)} />
          </Row>
        </div>
      </Section>

      <Section title="What leaves the Mac">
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
