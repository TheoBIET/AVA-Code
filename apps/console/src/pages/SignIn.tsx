import { Button, GitHubMark, GitLabMark, Input } from '@ava/ui';
import { ArrowUpRight, Check, Copy, KeyRound, ShieldCheck } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';

import { api, ApiError, type DeviceStep, type Provider, type ServerState } from '../api';
import { Logo } from '../parts/Logo';

/** The screens before the console: a server to claim with its setup code, or an admin to sign in with GitHub. */
function Frame({ children, version }: { children: ReactNode; version: string }) {
  return (
    <div className="relative grid min-h-full place-items-center p-6">
      <div className="console-light" aria-hidden="true" />
      <div className="flex w-full max-w-[420px] flex-col items-center gap-6">
        <div className="flex flex-col items-center gap-3">
          <Logo className="size-12 drop-shadow-[0_4px_12px_rgb(0_0_0/0.25)]" />
          <span className="text-xs font-medium tracking-[0.02em] text-faint">AVA Code · Sync server</span>
        </div>
        <div className="glass relative flex w-full animate-sheet flex-col gap-5 rounded-sheet p-6">{children}</div>
        <span className="num text-[11px] text-faint">
          {window.location.host} · v{version}
        </span>
      </div>
    </div>
  );
}

/** The provider's name and mark. */
function site(provider: Provider | undefined) {
  return provider === 'gitlab' ? { name: 'GitLab', Mark: GitLabMark } : { name: 'GitHub', Mark: GitHubMark };
}

/**
 * GitHub's (or GitLab's) device flow: the code to type there, opened in a new tab, then a poll every 3 s until it is
 * done.
 */
function DeviceCode({
  step,
  onDone,
  onFailed,
}: {
  step: Extract<DeviceStep, { status: 'waiting' }>;
  onDone: () => void;
  onFailed: (error: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await api.device();
        if (stopped) return;
        if (next.status === 'done') return onDone();
        if (next.status === 'failed') return onFailed(next.error);
        if (next.status === 'none') return onFailed('The sign-in expired. Start again.');
      } catch (error) {
        if (stopped) return;
        // A network blip waits for the next poll; an answer from the server ends the wait.
        if (error instanceof ApiError && error.status !== 0) return onFailed(error.message);
      }
      timer = setTimeout(() => void poll(), 3000);
    };
    timer = setTimeout(() => void poll(), 3000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [onDone, onFailed]);

  async function copy() {
    await navigator.clipboard.writeText(step.userCode).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  const { name, Mark } = site(step.provider);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[17px] font-semibold tracking-[-0.01em]">Enter this code on {name}</h1>
        <p className="text-muted">{name} asks for it to confirm it is you. Come back here once you have approved.</p>
      </div>
      <button
        type="button"
        onClick={() => void copy()}
        title="Copy the code"
        className="group relative flex h-16 press items-center justify-center gap-3 rounded-plate bg-panel font-mono text-[26px] font-semibold tracking-[0.18em] shadow-[inset_0_0_0_1px_var(--color-border-strong)] hover:bg-plate-2"
      >
        {step.userCode}
        <span className="absolute right-3 text-faint transition-colors group-hover:text-foreground">
          {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
        </span>
      </button>
      <a
        href={step.verificationUri}
        target="_blank"
        rel="noreferrer"
        className="inline-flex h-9 press items-center justify-center gap-2 rounded-control bg-accent px-3 text-[13px] font-medium text-on-accent shadow-[inset_0_1px_0_rgb(255_255_255/0.18),0_1px_2px_color-mix(in_oklab,var(--color-accent)_40%,transparent)] hover:bg-accent-hover"
      >
        <Mark className="size-4" />
        Open {name}
        <ArrowUpRight className="size-4 opacity-70" />
      </a>
      <div className="flex items-center gap-2.5 text-xs text-muted" role="status">
        <span className="waiting-bar relative h-1 w-10 overflow-hidden rounded-full bg-hover" aria-hidden="true" />
        Waiting for {name}…
      </div>
    </div>
  );
}

function Failure({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="rounded-control bg-danger/10 px-3 py-2 text-xs text-danger shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-danger)_25%,transparent)]"
    >
      {message}
    </p>
  );
}

/** An unowned server: whoever has the setup code from its logs and signs in with GitHub becomes its owner. */
export function Setup({ state, onSignedIn }: { state: ServerState; onSignedIn: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Extract<DeviceStep, { status: 'waiting' }> | null>(null);

  async function submit(event: FormEvent, provider: Provider = 'github') {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await api.setup(code.trim(), provider);
      if (next.status === 'waiting') setStep(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Frame version={state.version}>
      {step ? (
        <DeviceCode
          step={step}
          onDone={onSignedIn}
          onFailed={(message) => {
            setStep(null);
            setError(message);
          }}
        />
      ) : (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <span className="mb-1 grid size-9 place-items-center bg-accent-soft squircle text-accent-text">
              <KeyRound className="size-4.5" aria-hidden="true" />
            </span>
            <h1 className="text-[17px] font-semibold tracking-[-0.01em]">Claim this server</h1>
            <p className="text-muted">
              It has no owner yet. It printed a setup code in its logs when it started: enter it, then sign in with
              GitHub. You become its owner and its first admin.
            </p>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted">Setup code</span>
            <Input
              autoFocus
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="From the server’s logs"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={error ? true : undefined}
              className="h-9 font-mono tracking-[0.06em]"
            />
          </label>
          {error && <Failure message={error} />}
          <Button type="submit" variant="primary" disabled={busy || code.trim() === ''} className="h-9 justify-center">
            <GitHubMark />
            Continue with GitHub
          </Button>
          {state.gitlab && (
            <Button
              type="button"
              disabled={busy || code.trim() === ''}
              onClick={(e) => void submit(e, 'gitlab')}
              className="h-9 justify-center"
            >
              <GitLabMark />
              Continue with GitLab
            </Button>
          )}
          <p className="text-[11px] leading-4 text-faint">
            Anyone who sees the logs could claim it: claim it right after you deploy it.
          </p>
        </form>
      )}
    </Frame>
  );
}

/** A claimed server: its admins sign in with GitHub. */
export function SignIn({ state, onSignedIn }: { state: ServerState; onSignedIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Extract<DeviceStep, { status: 'waiting' }> | null>(null);

  async function start(provider: Provider = 'github') {
    setBusy(true);
    setError(null);
    try {
      const next = await api.login(provider);
      if (next.status === 'waiting') setStep(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Frame version={state.version}>
      {step ? (
        <DeviceCode
          step={step}
          onDone={onSignedIn}
          onFailed={(message) => {
            setStep(null);
            setError(message);
          }}
        />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <span className="mb-1 grid size-9 place-items-center bg-accent-soft squircle text-accent-text">
              <ShieldCheck className="size-4.5" aria-hidden="true" />
            </span>
            <h1 className="text-[17px] font-semibold tracking-[-0.01em]">Sign in to the console</h1>
            <p className="text-muted">
              The shared projects on this server, the people and agents on them, and what the agents cost. For the
              server’s admins.
            </p>
          </div>
          {error && <Failure message={error} />}
          <Button variant="primary" disabled={busy} onClick={() => void start()} className="h-9 justify-center">
            <GitHubMark />
            Sign in with GitHub
          </Button>
          {state.gitlab && (
            <Button disabled={busy} onClick={() => void start('gitlab')} className="h-9 justify-center">
              <GitLabMark />
              Sign in with GitLab
            </Button>
          )}
        </div>
      )}
    </Frame>
  );
}
