import { CircleNotchIcon, CloudSlashIcon, EyeIcon, KeyIcon, UsersIcon, WarningIcon, XIcon } from '@getnothing/icons';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';

import {
  type JoinResult,
  type PendingJoin,
  type Project,
  type RefusedChange,
  type SharedMatch,
  api,
  errorMessage,
} from '@/lib/api';
import { formatAgo } from '@/lib/format';
import { MACHINE } from '@/lib/platform';
import { connecting, refreshShared, useShared } from '@/lib/shared';

import { SyncSignIn, serverHost, serverOfLink } from './SyncSignIn';
import { Button, IconButton, Input } from './ui';

/**
 * Above a project's views: a shared board that is offline (read-only until it reconnects) or has something to say, or,
 * for a local project,
 * a shared project of the same repository the user may join.
 */
export function SharedBanner({ project, onJoin }: { project: Project; onJoin: (link: string) => void }) {
  const shared = useShared(project);
  const match = useDiscovery(project);
  // The connection takes a moment at launch: nothing shows for it at first, and never the offline wording.
  const settled = useElapsed(2000);
  if (project.shared) {
    // The server wants a sign-in (no session yet, or it ended): the board waits, read-only.
    if (shared?.signIn)
      return (
        <Line icon={<KeyIcon className="size-4 shrink-0 text-muted" />}>
          <span className="min-w-0 truncate">
            Sign in to {serverHost(shared.signIn)} to sync this board. It is read-only until then.
          </span>
          <div className="ml-auto shrink-0">
            <SyncSignIn server={shared.signIn} compact onSignedIn={() => refreshShared(project.id)} />
          </div>
        </Line>
      );
    if (connecting(shared)) {
      if (!settled) return null;
      return (
        <Line icon={<CircleNotchIcon className="size-4 shrink-0 animate-spin text-muted" />}>
          <span className="text-muted">Connecting to the team’s sync server…</span>
        </Line>
      );
    }
    // Online, but something to know: changes the server refused, or a join that came without a folder.
    const notice = shared?.online ? (shared.error ?? shared.warning) : null;
    if (notice) return <Notice projectId={project.id} text={notice} refused={shared?.refused ?? []} />;
    if (shared?.online && shared.role === 'viewer')
      return (
        <Line icon={<EyeIcon className="size-4 shrink-0 text-muted" />}>
          <span>You can read this board; an owner can let you edit.</span>
        </Line>
      );
    if (!shared || shared.online) return null;
    return (
      <Line icon={<CloudSlashIcon className="size-4 shrink-0 text-muted" />}>
        <span>Offline: the shared board is read-only until it reconnects.</span>
        {shared.error && <span className="truncate text-muted">{shared.error}</span>}
      </Line>
    );
  }
  if (!match) return null;
  return (
    <div className="flex items-center gap-2 border-b border-border bg-panel px-4 py-2 text-[13px]">
      <UsersIcon className="size-4 shrink-0 text-muted" />
      <span>
        Your team shares <span className="font-medium">{match.name}</span>, a board of this repository.
        {match.access === 'requested' && <span className="text-muted"> You asked to join; an owner decides.</span>}
      </span>
      <div className="ml-auto flex items-center gap-1">
        {match.access === 'none' && (
          <Button variant="secondary" onClick={() => onJoin(match.link)}>
            Join
          </Button>
        )}
        <IconButton label="Dismiss" onClick={() => dismiss(project.id, match.id)}>
          <XIcon className="size-4" />
        </IconButton>
      </div>
    </div>
  );
}

/** A line above the project's views. */
function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div role="status" className="flex items-center gap-2 border-b border-border bg-panel px-4 py-2 text-[13px]">
      {icon}
      {children}
    </div>
  );
}

/**
 * Something to know about an online board; the changes the server refused, each with why, under "Details". A conflict
 * (changed here and on the server while AVA had lost track of what it sent) waits for the user to pick a side.
 */
function Notice({ projectId, text, refused }: { projectId: string; text: string; refused: RefusedChange[] }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const conflicts = refused.filter((change) => change.conflict).length;
  async function resolve(taskId: string | null, keepMine: boolean) {
    setError(null);
    try {
      await api.resolveSharedConflict(projectId, taskId, keepMine);
      refreshShared(projectId);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <div role="status" className="border-b border-border bg-panel px-4 py-2 text-[13px]">
      <div className="flex items-center gap-2">
        <WarningIcon className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 truncate">{text}</span>
        {refused.length > 0 && (
          <Button variant="ghost" className="ml-auto shrink-0" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? 'Hide details' : 'Details'}
          </Button>
        )}
      </div>
      {open && refused.length > 0 && (
        <ul className="mt-1.5 flex flex-col gap-1.5 pb-1 pl-6">
          {conflicts > 1 && (
            <li className="flex items-center gap-1">
              <span className="text-muted">All {conflicts} conflicts:</span>
              <Button variant="ghost" onClick={() => void resolve(null, true)}>
                Keep mine
              </Button>
              <Button variant="ghost" onClick={() => void resolve(null, false)}>
                Take the server’s
              </Button>
            </li>
          )}
          {refused.map((change) => (
            <li key={`${change.conflict ? 'conflict' : 'refused'} ${change.taskId}`} className="min-w-0">
              <div className="flex min-w-0 items-center gap-1">
                <div className="min-w-0 truncate">
                  <span className="font-medium">{change.title || 'Untitled task'}</span>
                  <span className="text-muted"> · {change.fields.join(', ')}</span>
                </div>
                {change.conflict && (
                  <div className="ml-auto flex shrink-0 items-center">
                    <Button variant="ghost" onClick={() => void resolve(change.taskId, true)}>
                      Keep mine
                    </Button>
                    <Button variant="ghost" onClick={() => void resolve(change.taskId, false)}>
                      Take the server’s
                    </Button>
                  </div>
                )}
              </div>
              <div className="text-muted">{change.why}</div>
            </li>
          ))}
          {error && <li className="text-danger">{error}</li>}
        </ul>
      )}
    </div>
  );
}

/** Whether `ms` went by since the component showed. */
function useElapsed(ms: number): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setDone(true), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
  return done;
}

const DISMISSED = 'ava.shared.dismissed';

/** Sent when the user's requests to join change (asked, cancelled): the discovery banners read them again. */
const JOINS = 'ava.shared.joins';

const joinsChanged = () => window.dispatchEvent(new Event(JOINS));

function dismissed(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(DISMISSED) ?? '[]');
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function dismiss(projectId: string, sharedId: string) {
  localStorage.setItem(DISMISSED, JSON.stringify([...dismissed(), `${projectId}:${sharedId}`]));
  window.dispatchEvent(new Event(DISMISSED));
}

/** A shared project of this local project's repository, not joined yet and not dismissed. */
function useDiscovery(project: Project): SharedMatch | null {
  const [matches, setMatches] = useState<SharedMatch[]>([]);
  const [hidden, setHidden] = useState(dismissed);
  const local = !project.shared;
  useEffect(() => {
    if (!local) return;
    let alive = true;
    const load = () =>
      void api.sharedForRepo(project.id).then(
        (found) => alive && setMatches(found),
        () => {},
      );
    load();
    window.addEventListener(JOINS, load);
    return () => {
      alive = false;
      window.removeEventListener(JOINS, load);
    };
  }, [project.id, local]);
  useEffect(() => {
    const update = () => setHidden(dismissed());
    window.addEventListener(DISMISSED, update);
    return () => window.removeEventListener(DISMISSED, update);
  }, []);
  if (!local) return null;
  return (
    matches.find(
      (m) => (m.access === 'none' || m.access === 'requested') && !hidden.includes(`${project.id}:${m.id}`),
    ) ?? null
  );
}

/**
 * Joins a shared project from its link. Owners approve new people, so it may only be asked; once in, the open tasks
 * of a local project of the same repository may be copied to the shared board.
 */
export function JoinSharedDialog({
  link: initial,
  onJoined,
  onClose,
}: {
  link?: string;
  onJoined: (project: Project) => void;
  onClose: () => void;
}) {
  const [link, setLink] = useState(initial ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<JoinResult | null>(null);
  const [pending, setPending] = useState<PendingJoin[]>([]);
  // The link's server, while AVA has no session on it: signing in comes first.
  const [signIn, setSignIn] = useState<string | null>(null);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  // The requests still waiting for an owner, to cancel one.
  useEffect(() => {
    let alive = true;
    void api.pendingJoins().then(
      (list) => alive && setPending(list),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, []);

  async function cancel(join: PendingJoin) {
    setError(null);
    try {
      await api.cancelJoin(join.server, join.id);
      setPending((list) => list.filter((j) => !(j.server === join.server && j.id === join.id)));
      joinsChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!link.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const server = serverOfLink(link);
      if (server && !(await api.syncSession(server))) {
        setSignIn(server);
        return;
      }
      setSignIn(null);
      const joined = await api.joinShared(link.trim());
      joinsChanged();
      if (joined.project && !joined.localCopy && !joined.warning) {
        onJoined(joined.project);
        onClose();
        return;
      }
      setResult(joined);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function copyTasks(from: string, project: Project) {
    setBusy(true);
    setError(null);
    try {
      onJoined(await api.copyOpenTasks(from, project.id));
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const joined = result?.project ?? null;
  const copy = joined ? result?.localCopy : null;
  let step: 'link' | 'signIn' | 'requested' | 'copy' | 'joined' = 'link';
  if (signIn) step = 'signIn';
  else if (result?.access === 'requested') step = 'requested';
  else if (copy) step = 'copy';
  else if (joined) step = 'joined';
  const tasks = (n: number) => `${n} open ${n === 1 ? 'task' : 'tasks'}`;
  return (
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/50 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="join-shared-title"
        onSubmit={(e) => void submit(e)}
        className="flex w-full max-w-md animate-pop flex-col gap-4 rounded-xl border border-border-strong bg-panel p-5 shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <h2 id="join-shared-title" className="text-[15px] font-semibold">
          {joined ? `You joined ${joined.name}` : 'Join a shared project'}
        </h2>
        {step === 'requested' && (
          <p className="text-[13px] text-muted">
            You asked to join. It appears in AVA as soon as an owner lets you in.
          </p>
        )}
        {step === 'copy' && copy && (
          <p className="text-[13px] text-muted">
            {copy.name}, on this {MACHINE}, has {tasks(copy.openTasks)}. Copy them to the shared board, so the team sees
            them too?
          </p>
        )}
        {step === 'signIn' && signIn && (
          <>
            <p className="text-[13px] text-muted">
              Sign in to {serverHost(signIn)} with GitHub or GitLab first. The server gets a session of its own, never
              your own token.
            </p>
            <SyncSignIn
              server={signIn}
              onSignedIn={() => {
                setSignIn(null);
                void submit();
              }}
            />
          </>
        )}
        {result?.warning && <p className="text-[13px] text-muted">{result.warning}</p>}
        {step === 'link' && (
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">The link a teammate sent you</span>
            <Input
              autoFocus
              placeholder="https://sync.example.com/join/…"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
          </label>
        )}
        {step === 'link' && pending.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">Waiting for an owner</span>
            <ul className="rounded-lg border border-border">
              {pending.map((join) => (
                <li
                  key={`${join.server} ${join.id}`}
                  className="flex h-10 items-center gap-2 border-b border-border px-3 last:border-b-0"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs" title={`${join.server}/join/${join.id}`}>
                    {serverHost(join.server)} · {join.id}
                  </span>
                  <span className="shrink-0 text-xs text-faint">{formatAgo(join.at / 1000)}</span>
                  <Button variant="ghost" onClick={() => void cancel(join)}>
                    Cancel
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && <p className="text-[13px] text-danger">{error}</p>}
        <div className="mt-1 flex items-center justify-end gap-2">
          {step === 'requested' && (
            <Button type="button" variant="primary" onClick={onClose}>
              Done
            </Button>
          )}
          {step === 'signIn' && (
            <Button type="button" onClick={() => setSignIn(null)}>
              Back
            </Button>
          )}
          {step === 'joined' && joined && (
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                onJoined(joined);
                onClose();
              }}
            >
              Open {joined.name}
            </Button>
          )}
          {step === 'copy' && copy && joined && (
            <>
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  onJoined(joined);
                  onClose();
                }}
              >
                Not now
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={busy}
                onClick={() => void copyTasks(copy.projectId, joined)}
              >
                Copy my {tasks(copy.openTasks)}
              </Button>
            </>
          )}
          {step === 'link' && (
            <>
              <Button type="button" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy || !link.trim()}>
                {busy ? 'Joining…' : 'Join'}
              </Button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
