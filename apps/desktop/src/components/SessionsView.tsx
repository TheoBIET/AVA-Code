import { revealItemInDir } from '@tauri-apps/plugin-opener';
import {
  Code2,
  GitBranch,
  ListTodo,
  MoreHorizontal,
  Plus,
  RotateCw,
  SquareTerminal,
  TriangleAlert,
} from 'lucide-react';
import { type FormEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';

import {
  AGENT_NAMES,
  type AgentKind,
  type AgentProcess,
  type NewSession,
  type Project,
  type ProjectSessions,
  type Session,
  api,
  errorMessage,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { baseName, shortPath } from '@/lib/format';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { sessionState } from '@/lib/sessionState';
import { timeAgo } from '@/lib/time';
import type { ProjectActions } from '@/lib/useProjects';

import { Creature } from './Creature';
import { type MenuItem, useOverlay } from './Overlay';
import { PetAvatar } from './pets/PetAvatar';
import { ProviderIcon } from './ProviderIcon';
import { Button, IconButton, Input } from './ui';

type Props = { project: Project; actions: ProjectActions };

const agentName = (kind: AgentKind) => AGENT_NAMES[kind];

/**
 * The project's sessions, like Orca's workspaces: each one a branch checked out in its own folder (a git worktree), so
 * several agents work side by side without touching the project's folder. Reloads when AVA comes back to the front.
 */
export function SessionsView({ project, actions }: Props) {
  const [data, setData] = useState<ProjectSessions | null>(() => peek(`sessions:${project.id}`));
  const [running, setRunning] = useState<AgentProcess[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const installed = useInstalledAgents();
  const { openMenu, confirm } = useOverlay();

  // Only the last read counts: an earlier one may come back after it, with what was before a change.
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!project.path) return;
    const ask = ++asked.current;
    try {
      const answer = await api.projectSessions(project.id);
      if (ask !== asked.current) return;
      setData(keep(`sessions:${project.id}`, answer));
      setError(null);
    } catch (e) {
      if (ask === asked.current) setError(errorMessage(e));
    }
    api.resources().then(
      (r) => setRunning(r.agents),
      () => {},
    );
  }, [project.id, project.path]);

  useEffect(() => {
    setData(peek(`sessions:${project.id}`));
    void load();
    const onFocus = () => void load();
    // A session renamed in the sidebar: its new name at once, from the cache, then the backend's.
    const onChanged = (e: Event) => {
      if (!(e instanceof CustomEvent) || e.detail !== project.id) return;
      asked.current += 1;
      setData(peek(`sessions:${project.id}`));
      void load();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener(SESSIONS_CHANGED, onChanged);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener(SESSIONS_CHANGED, onChanged);
    };
  }, [load, project.id]);

  /**
   * Runs an action, then reads the sessions again. `gone` leaves the list at once (optimistic); a failure brings them
   * back and says why in a toast, with Retry.
   */
  async function run(error: string, task: () => Promise<unknown>, gone: string[] = []) {
    const before = data;
    await optimistic({
      apply: () => {
        if (gone.length) setData((d) => d && { ...d, sessions: d.sessions.filter((s) => !gone.includes(s.path)) });
      },
      call: task,
      rollback: () => setData(before),
      error,
    });
    await load();
  }

  const { menu: sessionMenu, remove } = useSessionMenu(project, run);

  /** Merged sessions go, but one with uncommitted changes stays: that work is not in git yet. */
  async function removeMerged(merged: Session[]) {
    const [clean, dirty] = [merged.filter((s) => s.changes === 0), merged.filter((s) => s.changes > 0)];
    const skipped = dirty.length > 0 ? ` ${plural(dirty.length, 'session')} with uncommitted changes will stay.` : '';
    if (clean.length === 0) {
      notify.info('Nothing removed', skipped.trim());
      return;
    }
    const ok = await confirm({
      title: `Remove ${plural(clean.length, 'merged session')}?`,
      body: `Their folders and branches are deleted: ${clean.map((s) => s.name).join(', ')}.${skipped}`,
      confirmLabel: `Remove ${clean.length}`,
      danger: true,
    });
    if (!ok) return;
    await run(
      'Couldn’t remove the merged sessions',
      async () => {
        for (const s of clean) await api.removeSession(project.id, s.path, true);
      },
      clean.map((s) => s.path),
    );
  }

  function menu(event: MouseEvent, session: Session) {
    event.preventDefault();
    openMenu(event, sessionMenu(session));
  }

  const folder = project.path ? baseName(project.path) : '';
  const canCreate = Boolean(data?.repository && data.hasCommits);
  // Worktrees AVA did not open stay out of the list until imported.
  const own = data?.sessions.filter((s) => s.id !== null) ?? [];
  const outside = data?.sessions.filter((s) => s.id === null && !s.missing) ?? [];
  const merged = own.filter((s) => s.state === 'merged' && !s.missing);

  return (
    <div className="min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-10 py-8">
        <header className="flex items-start gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
              Sessions
              {data && <span className="font-normal text-muted tabular-nums">{own.length}</span>}
            </h2>
            {data?.root && (
              <p className="truncate font-mono text-xs text-muted" title={data.root}>
                {shortPath(data.root)}
              </p>
            )}
          </div>
          {project.path && (
            <div className="ml-auto flex shrink-0 gap-2">
              <IconButton label="Read the sessions again" onClick={() => void load()}>
                <RotateCw />
              </IconButton>
              <Button variant="primary" disabled={!canCreate} onClick={() => setCreating(true)}>
                <Plus /> New session
              </Button>
            </div>
          )}
        </header>

        {error && <p className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-danger">{error}</p>}

        {!project.path && (
          <Empty>
            <p>Sessions are branches checked out in folders of their own: choose the project’s folder first.</p>
            <Button onClick={() => void actions.pickProjectPath(project.id)}>Choose folder</Button>
          </Empty>
        )}
        {project.path && data === null && !error && <SessionsSkeleton />}
        {data && !data.repository && (
          <Empty>
            <p>{folder} is not a git repository: a session is a git branch in a folder of its own.</p>
          </Empty>
        )}
        {data?.repository && !data.hasCommits && (
          <Empty>
            <p>Make a first commit in {folder}: a session branches off a commit.</p>
          </Empty>
        )}
        {outside.length > 0 && (
          <ImportSessions
            sessions={outside}
            onImport={(paths) => run('Couldn’t import the sessions', () => api.importSessions(project.id, paths))}
          />
        )}

        {canCreate && own.length === 0 && (
          <Empty>
            <p>
              No sessions yet. Each one is a branch checked out in its own folder, so Claude Code or Codex can work on a
              task while you, or another agent, keep working in {folder}.
            </p>
            <Button onClick={() => setCreating(true)}>
              <Plus /> New session
            </Button>
          </Empty>
        )}

        {merged.length > 0 && (
          <p className="-mb-3 flex justify-end text-xs">
            <button
              type="button"
              onClick={() => void removeMerged(merged)}
              className="text-muted transition-colors duration-100 hover:text-foreground"
            >
              Remove merged sessions ({merged.length})
            </button>
          </p>
        )}

        {own.length > 0 && (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
            {own.map((session) => (
              <SessionRow
                key={session.path}
                projectId={project.id}
                session={session}
                defaultBranch={data?.defaultBranch ?? null}
                agents={installed}
                task={project.tasks.find((t) => t.id === session.taskId)?.title ?? null}
                running={running.filter(
                  (a) => a.cwd !== null && (a.cwd === session.path || a.cwd.startsWith(`${session.path}/`)),
                )}
                onAgent={(kind) =>
                  void run('Couldn’t start the agent', () => api.sessionAgent(project.id, session.path, kind))
                }
                onOpen={(app) =>
                  void run('Couldn’t open the session', () => api.openSession(project.id, session.path, app))
                }
                onRemove={() => void remove(session, false)}
                onMenu={(e) => menu(e, session)}
              />
            ))}
          </ul>
        )}
      </div>

      {creating && data && (
        <NewSessionDialog
          project={project}
          data={data}
          agents={installed}
          onCreate={async (session) => {
            try {
              await api.createSession(project.id, session);
              await load();
              return true;
            } catch (e) {
              notify.error('Couldn’t create the session', e);
              return false;
            }
          }}
          onClose={() => setCreating(false)}
        />
      )}
    </div>
  );
}

function SessionRow({
  projectId,
  session,
  defaultBranch,
  agents,
  task,
  running,
  onAgent,
  onOpen,
  onRemove,
  onMenu,
}: {
  projectId: string;
  session: Session;
  defaultBranch: string | null;
  agents: AgentKind[];
  task: string | null;
  running: AgentProcess[];
  onAgent: (kind: AgentKind) => void;
  onOpen: (app: 'editor' | 'terminal') => void;
  onRemove: () => void;
  onMenu: (event: MouseEvent) => void;
}) {
  const kinds = [...new Set(running.map((r) => r.kind))];
  const state = sessionState(session, defaultBranch);
  return (
    <li onContextMenu={onMenu} className="group flex items-center gap-3 px-4 py-3 hover:bg-hover/40">
      {session.agent ? (
        <Creature
          kind={session.agent}
          state={kinds.length > 0 ? 'working' : 'idle'}
          size={30}
          title={`${agentName(session.agent)}, ${kinds.length > 0 ? 'working' : 'idle'}`}
        />
      ) : (
        <span className="grid size-[30px] shrink-0 place-items-center rounded-control bg-hover text-muted">
          <state.Icon className={`size-4 ${state.tone}`} />
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <PetAvatar
            projectId={projectId}
            petKey={session.memberId ? `member:${session.memberId}` : `session:${session.path}`}
            owner="this session"
            size={22}
          />
          <span className="truncate font-medium" title={session.path}>
            {session.name}
          </span>
          {kinds.map((kind) => (
            <span
              key={kind}
              className="flex shrink-0 items-center gap-1.5 rounded-full bg-success/10 px-2 py-px text-xs text-success"
            >
              <span className="size-1.5 animate-pulse rounded-full bg-success" />
              {agentName(kind)}
            </span>
          ))}
          {session.id === null && (
            <span className="shrink-0 rounded-full border border-border px-2 py-px text-xs text-muted">
              Made outside AVA
            </span>
          )}
        </div>
        {session.missing ? (
          <p className="flex items-center gap-1.5 text-xs text-warning">
            <TriangleAlert className="size-3.5" /> Its folder is gone.
            <button type="button" onClick={onRemove} className="text-foreground hover:underline">
              Forget it
            </button>
          </p>
        ) : (
          <p className="flex min-w-0 items-center gap-x-2.5 text-xs text-muted">
            <span
              className="flex max-w-[45%] min-w-0 shrink-0 items-center gap-1 font-mono"
              title={state.title ?? session.branch ?? 'Detached HEAD'}
            >
              <state.Icon className={`size-3.5 shrink-0 ${state.title ? state.tone : ''}`} />
              <span className={`truncate ${state.branchTone}`}>{session.branch ?? 'detached'}</span>
            </span>
            {session.base && <span className="shrink-0">from {session.base}</span>}
            <Counts session={session} />
            {session.lastCommit && (
              <span className="min-w-0 truncate" title={session.lastCommit.subject}>
                {session.lastCommit.subject} · {timeAgo(new Date(session.lastCommit.time).toISOString())}
              </span>
            )}
          </p>
        )}
        {task && (
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
            <ListTodo className="size-3.5 shrink-0" />
            <span className="truncate">{task}</span>
          </p>
        )}
      </div>
      {!session.missing && (
        <div className="flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity duration-100 group-hover:opacity-100">
          {agents.map((kind) => (
            <IconButton key={kind} label={`Open ${agentName(kind)} in this session`} onClick={() => onAgent(kind)}>
              <ProviderIcon kind={kind} className="size-4" />
            </IconButton>
          ))}
          <IconButton label="Open in editor" onClick={() => onOpen('editor')}>
            <Code2 />
          </IconButton>
          <IconButton label="Open in Terminal" onClick={() => onOpen('terminal')}>
            <SquareTerminal />
          </IconButton>
          <IconButton label="More" onClick={onMenu}>
            <MoreHorizontal />
          </IconButton>
        </div>
      )}
    </li>
  );
}

/** Commits ahead of and behind its base, and uncommitted changes. */
function Counts({ session }: { session: Session }) {
  const parts: { text: string; title: string; tone: string }[] = [];
  if (session.ahead > 0)
    parts.push({ text: `↑${session.ahead}`, title: plural(session.ahead, 'commit') + ' ahead', tone: 'text-success' });
  if (session.behind > 0)
    parts.push({ text: `↓${session.behind}`, title: plural(session.behind, 'commit') + ' behind', tone: '' });
  if (session.changes > 0)
    parts.push({
      text: plural(session.changes, 'change'),
      title: plural(session.changes, 'uncommitted change'),
      tone: 'text-warning',
    });
  return (
    <>
      {parts.map((p) => (
        <span key={p.title} title={p.title} className={`shrink-0 tabular-nums ${p.tone}`}>
          {p.text}
        </span>
      ))}
    </>
  );
}

/** The list's shape while git answers. */
function SessionsSkeleton() {
  return (
    <ul
      aria-label="Reading the worktrees"
      aria-busy="true"
      className="divide-y divide-border overflow-hidden rounded-lg border border-border"
    >
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex items-center gap-3 px-4 py-3.5">
          <div className="skeleton size-8 rounded-lg" style={{ animationDelay: `${i * 80}ms` }} />
          <div className="flex flex-1 flex-col gap-2">
            <div className="skeleton h-3 w-40 rounded" style={{ animationDelay: `${i * 80}ms` }} />
            <div className="skeleton h-2.5 w-64 rounded" style={{ animationDelay: `${i * 80}ms` }} />
          </div>
          <div className="skeleton h-6 w-20 rounded-md" />
        </li>
      ))}
    </ul>
  );
}

/**
 * Worktrees of this repository that AVA did not open: by hand, from another tool, or from an agent. Imported, they
 * become sessions like the others, so AVA can start agents in them, follow their changes and resume them.
 */
function ImportSessions({
  sessions,
  onImport,
}: {
  sessions: { path: string; name: string; branch: string | null }[];
  onImport: (paths: string[]) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const take = async (paths: string[]) => {
    setBusy(true);
    await onImport(paths);
    setBusy(false);
  };
  return (
    <section className="flex flex-col overflow-hidden rounded-lg border border-border bg-panel/60">
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent">
          <GitBranch className="size-4" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">
            {sessions.length === 1 ? 'A worktree' : `${sessions.length} worktrees`} started outside AVA
          </span>
          <span className="text-xs text-muted">
            Bring {sessions.length === 1 ? 'it' : 'them'} in to run agents there, follow the changes and pick the work
            up after a restart.
          </span>
        </div>
        <Button variant="ghost" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide' : 'Review'}
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => void take(sessions.map((s) => s.path))}>
          {sessions.length === 1 ? 'Bring in' : 'Bring all in'}
        </Button>
      </div>
      {open && (
        <ul className="divide-y divide-border border-t border-border">
          {sessions.map((s) => (
            <li key={s.path} className="flex items-center gap-3 px-4 py-2">
              <GitBranch className="size-3.5 shrink-0 text-faint" />
              <span className="truncate">{s.branch ?? s.name}</span>
              <span className="min-w-0 truncate font-mono text-xs text-faint" title={s.path}>
                {shortPath(s.path)}
              </span>
              <Button className="ml-auto" disabled={busy} onClick={() => void take([s.path])}>
                Bring in
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border px-5 py-6 text-muted [&>p]:max-w-[60ch]">
      {children}
    </div>
  );
}

function NewSessionDialog({
  project,
  data,
  agents,
  onCreate,
  onClose,
}: {
  project: Project;
  data: ProjectSessions;
  agents: AgentKind[];
  onCreate: (session: NewSession) => Promise<boolean>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [base, setBase] = useState(data.branch ?? data.branches[0] ?? '');
  const [taskId, setTaskId] = useState('');
  const [agent, setAgent] = useState<AgentKind | null>(agents[0] ?? null);
  const [busy, setBusy] = useState(false);
  const tasks = project.tasks.filter((t) => t.status !== 'done' && !t.archived);
  const task = tasks.find((t) => t.id === taskId);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const ok = await onCreate({ name: name.trim(), base: base || null, taskId: taskId || null, agent });
    setBusy(false);
    if (ok) onClose();
  }

  const branch = slug(name.trim() || task?.title || '') || 'session';
  const field =
    'h-8 rounded-md border border-border-strong bg-panel px-2 text-[13px] focus:border-accent focus:outline-none';

  return (
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/50 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-session-title"
        onSubmit={(e) => void submit(e)}
        className="flex w-full max-w-md animate-pop flex-col gap-4 rounded-xl border border-border-strong bg-panel p-5 shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <h2 id="new-session-title" className="text-[15px] font-semibold">
          New session
        </h2>
        {tasks.length > 0 && (
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">Task</span>
            <select value={taskId} onChange={(e) => setTaskId(e.target.value)} className={field}>
              <option value="">None</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">Name</span>
          <Input
            autoFocus
            placeholder={task?.title ?? 'Fix the login redirect'}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">Start from</span>
          <select value={base} onChange={(e) => setBase(e.target.value)} className={`${field} font-mono`}>
            {data.branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-xs text-muted">Start an agent</legend>
          <div className="grid grid-cols-3 gap-1.5">
            {[null, ...agents].map((kind) => (
              <button
                key={kind ?? 'none'}
                type="button"
                aria-pressed={agent === kind}
                onClick={() => setAgent(kind)}
                className={`flex h-8 items-center justify-center gap-1.5 rounded-md border text-[13px] transition-colors duration-100 ${
                  agent === kind
                    ? 'border-accent bg-accent/10 text-foreground'
                    : 'border-border text-muted hover:bg-hover hover:text-foreground'
                }`}
              >
                {kind && <ProviderIcon kind={kind} className="size-4" />}
                {kind ? agentName(kind) : 'None'}
              </button>
            ))}
          </div>
        </fieldset>
        <p className="flex items-start gap-2 text-xs text-muted">
          <GitBranch className="mt-px size-3.5 shrink-0" />
          <span>
            Creates the branch <span className="font-mono text-foreground">{branch}</span> in{' '}
            <span className="font-mono text-foreground">
              {shortPath(data.root)}/{branch}
            </span>
            {agent && `, then opens ${agentName(agent)} there in Terminal${task ? ' with the task' : ''}`}.
          </span>
        </p>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !base}>
            {busy ? 'Creating…' : 'Create session'}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** Sent with a project's id when its sessions change elsewhere (a rename in the sidebar). */
export const SESSIONS_CHANGED = 'ava-sessions-changed';

/** Runs a change to the sessions, `gone` leaving the list at once; a failure says why in a toast. */
type RunSessions = (error: string, task: () => Promise<unknown>, gone?: string[]) => Promise<void>;

/**
 * A session's menu, in the Sessions tab and the sidebar, as Orca's and VS Code's: start an agent in it, open it
 * elsewhere, rename it (where `onRename` is given), copy its path or branch, then remove it, asked first.
 */
export function useSessionMenu(
  project: Project,
  run: RunSessions,
  onRename?: (session: Session) => void,
): { menu: (session: Session) => MenuItem[]; remove: (session: Session, deleteBranch: boolean) => Promise<void> } {
  const installed = useInstalledAgents();
  const { confirm } = useOverlay();

  async function remove(session: Session, deleteBranch: boolean) {
    const lost = session.changes > 0 ? ` Its ${plural(session.changes, 'uncommitted change')} will be lost.` : '';
    const ok = await confirm({
      title: deleteBranch ? `Remove ${session.name} and its branch?` : `Remove ${session.name}?`,
      body: deleteBranch
        ? `Its folder and the branch ${session.branch ?? ''} are deleted, with commits that are on no other branch.${lost}`
        : `Its folder is deleted; the branch ${session.branch ?? ''} stays, to pick up again or merge.${lost}`,
      confirmLabel: deleteBranch ? 'Remove session and branch' : 'Remove session',
      danger: true,
    });
    if (ok) {
      await run('Couldn’t remove the session', () => api.removeSession(project.id, session.path, deleteBranch), [
        session.path,
      ]);
    }
  }

  const menu = (session: Session): MenuItem[] => [
    ...installed.map((kind) => ({
      label: `Open ${agentName(kind)}`,
      mark: <ProviderIcon kind={kind} className="size-3.5" />,
      disabled: session.missing,
      onSelect: () => void run('Couldn’t start the agent', () => api.sessionAgent(project.id, session.path, kind)),
    })),
    'separator',
    {
      label: 'Open in editor',
      disabled: session.missing,
      onSelect: () => void run('Couldn’t open the editor', () => api.openSession(project.id, session.path, 'editor')),
    },
    {
      label: 'Open in Terminal',
      disabled: session.missing,
      onSelect: () => void run('Couldn’t open Terminal', () => api.openSession(project.id, session.path, 'terminal')),
    },
    { label: 'Show in Finder', disabled: session.missing, onSelect: () => void revealItemInDir(session.path) },
    'separator',
    ...(onRename && session.id !== null ? [{ label: 'Rename…', onSelect: () => onRename(session) }] : []),
    { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(session.path) },
    ...(session.branch
      ? [{ label: 'Copy branch name', onSelect: () => void navigator.clipboard.writeText(session.branch ?? '') }]
      : []),
    'separator',
    { label: 'Remove…', danger: true, onSelect: () => void remove(session, false) },
    ...(session.branch
      ? [{ label: 'Remove with its branch…', danger: true, onSelect: () => void remove(session, true) }]
      : []),
  ];

  return { menu, remove };
}

/** The agents installed on this Mac, Claude Code first. */
function useInstalledAgents(): AgentKind[] {
  const [kinds, setKinds] = useState<AgentKind[]>([]);
  useEffect(() => {
    api.agentsOverview().then(
      (o) => setKinds(o.agents.filter((a) => a.path !== null).map((a) => a.kind)),
      () => {},
    );
  }, []);
  return kinds;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Mirrors `projects::slug` in the backend. */
function slug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
