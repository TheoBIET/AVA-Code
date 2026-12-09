import { Download, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { canUpdate, check, install as installUpdate, type Update, version } from '@/lib/updates';

type State =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'latest' }
  | { state: 'available'; update: Update }
  | { state: 'installing'; update: Update; done: number; total: number | null }
  | { state: 'failed'; error: string };

/** Checked a few seconds after launch, then every six hours. */
const FIRST_CHECK = 5_000;
const EVERY = 6 * 60 * 60 * 1000;

/**
 * AVA's version, and its updates (as in OpenVI): a newer release on GitHub shows as an "Update" button that downloads
 * it, checks its signature, installs it and restarts. A click on the version checks at once. Development builds never
 * check.
 */
export function AppUpdateSegment() {
  const [status, setStatus] = useState<State>({ state: 'idle' });
  const busy = useRef(false);
  const live = canUpdate;

  async function lookForUpdate(quiet: boolean) {
    if (busy.current || !live) return;
    busy.current = true;
    if (!quiet) setStatus({ state: 'checking' });
    try {
      const update = await check();
      setStatus(update ? { state: 'available', update } : { state: quiet ? 'idle' : 'latest' });
    } catch (error) {
      // Offline, or no release yet: said only when asked.
      setStatus(quiet ? { state: 'idle' } : { state: 'failed', error: String(error) });
    } finally {
      busy.current = false;
    }
  }

  useEffect(() => {
    if (!live) return;
    const first = window.setTimeout(() => void lookForUpdate(true), FIRST_CHECK);
    const every = window.setInterval(() => void lookForUpdate(true), EVERY);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);

  async function install(update: Update) {
    setStatus({ state: 'installing', update, done: 0, total: null });
    try {
      await installUpdate(update, (done, total) => setStatus({ state: 'installing', update, done, total }));
    } catch (error) {
      setStatus({ state: 'failed', error: String(error) });
    }
  }

  if (status.state === 'available') {
    const notes = status.update.body?.trim();
    return (
      <button
        type="button"
        onClick={() => void install(status.update)}
        title={`Install AVA Code ${status.update.version} and restart${notes ? `\n\n${notes}` : ''}`}
        className="flex h-6 items-center gap-1.5 rounded bg-accent px-2 font-medium text-white transition-opacity hover:opacity-90"
      >
        <Download className="size-3.5" />
        Update to {status.update.version}
      </button>
    );
  }
  if (status.state === 'installing') {
    const percent = status.total ? ` ${Math.min(100, Math.round((status.done / status.total) * 100))} %` : '';
    return (
      <span className="flex h-6 items-center gap-1.5 px-1.5 text-foreground tabular-nums">
        <RefreshCw className="size-3.5 animate-spin" />
        Updating to {status.update.version}
        {percent}
      </span>
    );
  }

  if (import.meta.env.DEV) {
    return (
      <span
        title={`Development build of ${version}: no updates`}
        className="flex h-[18px] items-center gap-1 rounded-full bg-warning px-2 text-[11px] font-semibold tracking-wide text-black uppercase"
      >
        <span className="size-1.5 rounded-full bg-black/60" />
        Development
      </span>
    );
  }

  let label = `v${version}`;
  let title = 'Check for updates';
  if (status.state === 'checking') label = `v${version} · checking…`;
  if (status.state === 'latest') label = `v${version} · up to date`;
  if (status.state === 'failed') {
    label = `v${version} · check failed`;
    title = status.error;
  }
  return (
    <button
      type="button"
      onClick={() => void lookForUpdate(false)}
      disabled={!live}
      title={live ? title : 'Development build: no updates'}
      className={`flex h-6 items-center rounded px-1.5 tabular-nums transition-colors hover:bg-hover hover:text-foreground disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-faint ${
        status.state === 'failed' ? 'text-warning' : 'text-faint'
      }`}
    >
      {label}
    </button>
  );
}
