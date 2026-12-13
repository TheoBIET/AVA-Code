import { ArrowsClockwiseIcon, DownloadSimpleIcon, WarningCircleIcon } from '@getnothing/icons';
import { useEffect, useRef, useState } from 'react';

import { liveAgentCount } from '@/lib/resume';
import { canUpdate, check, install as installUpdate, type Update, version } from '@/lib/updates';

import { useOverlay } from '../Overlay';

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
/** Coming back to the window checks again when the last check is older than this. */
const REFOCUS = 30 * 60 * 1000;

/**
 * AVA's version, and its updates (as in OpenVI): a newer release on GitHub shows as an "Update" button that downloads
 * it, checks its signature, installs it and restarts. A click on the version checks at once. Development builds never
 * check.
 */
export function AppUpdateSegment() {
  const [status, setStatus] = useState<State>({ state: 'idle' });
  const busy = useRef(false);
  const lastCheck = useRef(0);
  const live = canUpdate;
  const { confirm } = useOverlay();

  async function lookForUpdate(quiet: boolean) {
    if (busy.current || !live) return;
    busy.current = true;
    lastCheck.current = Date.now();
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

  // The answer shows a moment, then the version alone again.
  useEffect(() => {
    if (status.state !== 'latest' && status.state !== 'failed') return undefined;
    const timer = window.setTimeout(() => setStatus({ state: 'idle' }), status.state === 'latest' ? 2600 : 5000);
    return () => window.clearTimeout(timer);
  }, [status.state]);

  useEffect(() => {
    if (!live) return;
    const first = window.setTimeout(() => void lookForUpdate(true), FIRST_CHECK);
    const every = window.setInterval(() => void lookForUpdate(true), EVERY);
    // Back to AVA after a while: a release may have come out meanwhile.
    const onFocus = () => Date.now() - lastCheck.current > REFOCUS && void lookForUpdate(true);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
      window.removeEventListener('focus', onFocus);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);

  async function install(update: Update) {
    // Updating restarts AVA, which stops the agents in its terminals: they resume after, but say so first.
    const agents = liveAgentCount();
    if (agents > 0) {
      const ok = await confirm({
        title: `Update to ${update.version} now?`,
        body: `AVA Code restarts to update, which stops ${agents === 1 ? 'the agent' : `the ${agents} agents`} at work. ${agents === 1 ? 'It is' : 'They are'} offered to resume, in ${agents === 1 ? 'its' : 'their'} session, once AVA is back.`,
        confirmLabel: 'Update and restart',
      });
      if (!ok) return;
    }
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
        <DownloadSimpleIcon className="size-3.5" />
        Update to {status.update.version}
      </button>
    );
  }
  if (status.state === 'installing') {
    const percent = status.total ? ` ${Math.min(100, Math.round((status.done / status.total) * 100))} %` : '';
    return (
      <span className="flex h-6 items-center gap-1.5 px-1.5 text-foreground tabular-nums">
        <ArrowsClockwiseIcon className="size-3.5 animate-spin" />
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

  const experimental = version.includes('-exp');
  let hint = live ? 'Check for updates' : 'Development build: no updates';
  if (status.state === 'failed') hint = status.error;
  const shown = version.replace(/-exp\.\d+$/, '');
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => void lookForUpdate(false)}
        disabled={!live || status.state === 'checking'}
        title={hint}
        className="group flex h-6 items-center gap-1.5 rounded px-1.5 text-faint transition-colors duration-100 hover:bg-hover hover:text-foreground disabled:cursor-default"
      >
        {status.state === 'checking' && <ArrowsClockwiseIcon className="size-3 animate-spin" aria-hidden />}
        {status.state === 'latest' && (
          <svg viewBox="0 0 16 16" className="size-3.5 text-success" aria-hidden>
            <path
              d="M3.5 8.5l3 3 6-7"
              pathLength={1}
              className="ava-draw"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
        {status.state === 'failed' && <WarningCircleIcon className="size-3.5 text-warning" aria-hidden />}
        <span>v{shown}</span>
        {experimental && (
          <span className="rounded bg-accent/15 px-1 text-[10px] font-semibold tracking-wide text-accent uppercase">
            exp
          </span>
        )}
      </button>
      {(status.state === 'latest' || status.state === 'failed') && (
        <span
          role="status"
          className="pointer-events-none absolute right-0 bottom-full mb-2 flex animate-pop items-center gap-1.5 rounded-md border border-border-strong bg-panel px-2.5 py-1.5 text-xs whitespace-nowrap text-foreground shadow-[0_8px_24px_rgb(0_0_0/0.25)]"
        >
          {status.state === 'latest' ? (
            <>
              <span className="size-1.5 rounded-full bg-success" />
              Up to date{experimental ? ' · experimental' : ''}
            </>
          ) : (
            <>
              <span className="size-1.5 rounded-full bg-warning" />
              Could not check for updates
            </>
          )}
        </span>
      )}
    </div>
  );
}
