import { GitBranchIcon, PlugIcon } from '@getnothing/icons';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';

import {
  AGENT_NAMES,
  type AgentKind,
  type NewSession,
  type Project,
  type ProjectSessions,
  type Session,
  api,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { commandShortcut } from '@/lib/commands';
import { shortPath } from '@/lib/format';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { FILE_MANAGER } from '@/lib/platform';
import { requestPopout } from '@/lib/popout';
import { clonedServices } from '@/lib/repos';
import { isDone } from '@/lib/tasks';
import { moveTabs } from '@/lib/useEditor';

import { useMcpSharing, mcpLoad } from './McpSharing';
import { type MenuItem, useOverlay } from './Overlay';
import { ProviderIcon } from './ProviderIcon';
import { openSessionPanel } from './SessionPanel';
import { Button, Input } from './ui';

const agentName = (kind: AgentKind) => AGENT_NAMES[kind];

type Dialog = { kind: 'new' | 'import'; data: ProjectSessions };

/** What a dialog needs of the sessions, or why it cannot open. */
function unusable(kind: Dialog['kind'], data: ProjectSessions, folder: string): [string, string] | null {
  if (kind === 'import') {
    return outsideOf(data).length > 0
      ? null
      : ['No worktrees to bring in', 'Every worktree of this repository is already a session.'];
  }
  if (!data.repository)
    return ['Not a git repository', `${folder} is not one: a session is a git branch in a folder of its own.`];
  if (!data.hasCommits) return ['No commit yet', `Make a first commit in ${folder}: a session branches off a commit.`];
  return null;
}

/** Worktrees of this repository that AVA did not open: by hand, from another tool, or from an agent. */
const outsideOf = (data: ProjectSessions) => data.sessions.filter((s) => s.id === null && !s.missing);

/**
 * The project's sessions live in the sidebar; this is what they need beyond their menus, for the sidebar, the title
 * bar and the ⌘K palette: a new session (its dialog), the worktrees made outside AVA to bring in, the merged sessions
 * to remove and the ones whose folder is gone to forget. `dialogs` renders whichever is open.
 */
export function useSessionTools(project: Project): {
  newSession: () => void;
  bringIn: () => void;
  moveIntoAva: () => void;
  removeMerged: () => void;
  forgetMissing: () => void;
  dialogs: ReactNode;
} {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const installed = useInstalledAgents();
  const { confirm } = useOverlay();
  const key = `sessions:${project.id}`;
  const folder = project.path?.split('/').pop() ?? project.name;

  /** Tells the sidebar to read the sessions again. */
  const changed = () => window.dispatchEvent(new CustomEvent(SESSIONS_CHANGED, { detail: project.id }));

  async function read(): Promise<ProjectSessions | null> {
    if (!project.path) {
      notify.info('Choose the project’s folder first', 'Sessions are branches checked out in folders of their own.');
      return null;
    }
    try {
      return keep(key, await api.projectSessions(project.id));
    } catch (e) {
      notify.error('Couldn’t read the sessions', e);
      return null;
    }
  }

  /** Opens at once on what the sidebar read last, then takes git's fresh answer (new branches, say). */
  async function open(kind: Dialog['kind']) {
    const cached = project.path ? peek<ProjectSessions>(key) : null;
    if (cached && !unusable(kind, cached, folder)) setDialog({ kind, data: cached });
    const fresh = await read();
    if (!fresh) return;
    const why = unusable(kind, fresh, folder);
    if (why) {
      notify.info(...why);
      setDialog((d) => (d?.kind === kind ? null : d));
      return;
    }
    // Closed meanwhile, it stays closed.
    setDialog((d) => (!cached || d?.kind === kind ? { kind, data: fresh } : d));
  }

  /** Merged sessions go, but one with uncommitted changes stays: that work is not in git yet. */
  async function removeMerged() {
    const data = await read();
    if (!data) return;
    const merged = data.sessions.filter((s) => s.id !== null && s.state === 'merged' && !s.missing);
    const [clean, dirty] = [merged.filter((s) => s.changes === 0), merged.filter((s) => s.changes > 0)];
    const skipped = dirty.length > 0 ? ` ${plural(dirty.length, 'session')} with uncommitted changes will stay.` : '';
    if (clean.length === 0) {
      notify.info(merged.length ? 'Nothing removed' : 'No merged sessions', skipped.trim() || undefined);
      return;
    }
    const ok = await confirm({
      title: `Remove ${plural(clean.length, 'merged session')}?`,
      body: `${clean.length === 1 ? 'Its folder and branch are' : 'Their folders and branches are'} deleted: ${clean.map((s) => s.name).join(', ')}.${skipped}`,
      confirmLabel: `Remove ${clean.length}`,
      danger: true,
    });
    if (!ok) return;
    await optimistic({
      call: async () => {
        for (const s of clean) await api.removeSession(project.id, s.path, true);
      },
      error: 'Couldn’t remove the merged sessions',
    });
    changed();
  }

  /**
   * Worktrees agents made outside `~/ava/sessions`, moved in with git. The tabs of a moved session are kept under its
   * new path. Says what moved and what stayed, with why.
   */
  async function moveIntoAva() {
    const data = await read();
    if (!data) return;
    const count = data.sessions.filter((s) => s.misplaced).length;
    if (count === 0) {
      notify.info('Nothing to move', 'Every worktree is in ~/ava already.');
      return;
    }
    const ok = await confirm({
      title: `Move ${plural(count, 'worktree')} into ~/ava?`,
      body: 'Each goes to ~/ava/sessions with git worktree move: its branch and changes stay, and so do its tabs.',
      confirmLabel: 'Move',
    });
    if (!ok) return;
    try {
      const report = await api.moveWorktreesIntoAva(project.id);
      for (const { from, to } of report.moved) moveTabs(project.id, from, to);
      const left = report.skipped.map((s) => `${s.name}: ${s.reason}`).join('\n');
      const moved = report.moved.length;
      if (moved > 0) notify.success(`Moved ${plural(moved, 'worktree')} into ~/ava`, left || undefined);
      else notify.info('Nothing moved', left || undefined);
    } catch (e) {
      notify.error('Couldn’t move the worktrees', e);
    }
    changed();
  }

  /** Sessions whose folder was deleted outside AVA: forgotten, their branches kept. */
  async function forgetMissing() {
    const data = await read();
    if (!data) return;
    const missing = data.sessions.filter((s) => s.id !== null && s.missing);
    if (missing.length === 0) return;
    const ok = await confirm({
      title: `Forget ${plural(missing.length, 'session')}?`,
      body:
        missing.length === 1
          ? `The folder of ${missing[0]?.name ?? 'this session'} is gone. Its branch stays.`
          : `Their folders are gone: ${missing.map((s) => s.name).join(', ')}. Their branches stay.`,
      confirmLabel: 'Forget',
      danger: true,
    });
    if (!ok) return;
    await optimistic({
      call: async () => {
        for (const s of missing) await api.removeSession(project.id, s.path, false);
      },
      error: 'Couldn’t forget the sessions',
    });
    changed();
  }

  const close = () => setDialog(null);
  let dialogs: ReactNode = null;
  if (dialog?.kind === 'new') {
    dialogs = (
      <NewSessionDialog
        project={project}
        data={dialog.data}
        agents={installed}
        onCreate={async (session) => {
          try {
            await api.createSession(project.id, session);
            changed();
            return true;
          } catch (e) {
            notify.error('Couldn’t create the session', e);
            return false;
          }
        }}
        onClose={close}
      />
    );
  } else if (dialog?.kind === 'import') {
    const { data } = dialog;
    dialogs = (
      <ImportDialog
        sessions={outsideOf(data)}
        onImport={async (paths) => {
          const ok = await optimistic({
            call: () => api.importSessions(project.id, paths),
            error: 'Couldn’t import the sessions',
          });
          changed();
          if (!ok) return;
          // The others stay to bring in, one by one; none left, the dialog closes.
          const rest = { ...data, sessions: data.sessions.filter((s) => !paths.includes(s.path)) };
          setDialog(outsideOf(rest).length > 0 ? { kind: 'import', data: rest } : null);
        }}
        onClose={close}
      />
    );
  }

  return {
    newSession: () => void open('new'),
    bringIn: () => void open('import'),
    moveIntoAva: () => void moveIntoAva(),
    removeMerged: () => void removeMerged(),
    forgetMissing: () => void forgetMissing(),
    dialogs,
  };
}

/** A dialog on the glass, as the confirmations are; Escape or a click beside it closes it. */
export function Sheet({
  title,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  onClose: () => void;
  onSubmit?: (event: FormEvent) => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  const id = `sheet-${title.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit?.(e);
        }}
        className="glass relative flex w-full max-w-md animate-sheet flex-col gap-4 rounded-sheet p-5 glass-strong"
      >
        <h2 id={id} className="text-[15px] font-semibold">
          {title}
        </h2>
        {children}
      </form>
    </div>
  );
}

/**
 * The worktrees made outside AVA. Imported, they become sessions like the others, so AVA can start agents in them,
 * follow their changes and resume them.
 */
function ImportDialog({
  sessions,
  onImport,
  onClose,
}: {
  sessions: Session[];
  onImport: (paths: string[]) => Promise<unknown>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const take = async (paths: string[]) => {
    setBusy(true);
    await onImport(paths);
    setBusy(false);
  };
  return (
    <Sheet
      title={
        sessions.length === 1 ? 'A worktree started outside AVA' : `${sessions.length} worktrees started outside AVA`
      }
      onClose={onClose}
      onSubmit={() => void take(sessions.map((s) => s.path))}
    >
      <p className="-mt-2 text-muted">
        Bring {sessions.length === 1 ? 'it' : 'them'} in to run agents there, follow the changes and pick the work up
        after a restart.
      </p>
      <ul className="flex max-h-72 flex-col overflow-y-auto rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)] [&>*+*]:shadow-[0_-1px_0_var(--color-border)]">
        {sessions.map((s) => (
          <li key={s.path} className="flex items-center gap-3 px-3 py-2">
            <GitBranchIcon className="size-3.5 shrink-0 text-faint" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{s.branch ?? s.name}</span>
              <span className="truncate font-mono text-xs text-faint" title={s.path}>
                {shortPath(s.path)}
              </span>
            </span>
            <Button disabled={busy} onClick={() => void take([s.path])}>
              Bring in
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {sessions.length === 1 ? 'Bring in' : 'Bring all in'}
        </Button>
      </div>
    </Sheet>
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
  const [taskId, setTaskId] = useState('');
  // A project of several repositories asks which ones: the task's services, else the last used, else the first. Two or
  // more make a multi-repo session, a worktree in each on one branch.
  const repos = data.repos ?? [];
  const lastKey = `ava.session.repo.${project.id}`;
  const [pickedRepos, setRepos] = useState<string[] | null>(null);
  const taskService = project.tasks.find((t) => t.id === taskId)?.serviceIds ?? [];
  const pickable = repos.filter((r): r is typeof r & { serviceId: string } => r.serviceId !== null);
  const fromTask = pickable.filter((r) => taskService.includes(r.serviceId));
  const lastUsed = pickable.filter((r) => r.serviceId === localStorage.getItem(lastKey)).slice(0, 1);
  const firstRepo = pickable.filter((r) => r === repos[0]);
  const byDefault = [fromTask, lastUsed, firstRepo].find((list) => list.length > 0) ?? [];
  const chosen = pickedRepos ? pickable.filter((r) => pickedRepos.includes(r.serviceId)) : byDefault;
  const repo = chosen[0] ?? repos[0] ?? null;
  const several = chosen.length > 1;
  const toggleRepo = (id: string) =>
    setRepos(() => {
      const now = chosen.map((r) => r.serviceId);
      const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
      // One stays picked at least.
      return next.length > 0 ? next : now;
    });
  // Each repository of a multi-repo session starts from its own branch: its default one until picked.
  const [repoBases, setRepoBases] = useState<Record<string, string>>({});
  const branches = repo?.branches ?? data.branches;
  const [pickedBase, setBase] = useState<string | null>(null);
  const base =
    pickedBase !== null && branches.includes(pickedBase)
      ? pickedBase
      : (repo?.branch ?? data.branch ?? branches[0] ?? '');
  // The first agent installed until one is picked: the list may come after the dialog opens.
  const [picked, setAgent] = useState<AgentKind | null | undefined>(undefined);
  const agent = picked === undefined ? (agents[0] ?? null) : picked;
  const [busy, setBusy] = useState(false);
  const tasks = project.tasks.filter((t) => !isDone(project, t.status) && !t.archived);
  const task = tasks.find((t) => t.id === taskId);

  async function submit() {
    if (busy) return;
    setBusy(true);
    const serviceId = repos.length > 1 ? (repo?.serviceId ?? null) : null;
    if (serviceId) localStorage.setItem(lastKey, serviceId);
    const ok = await onCreate(
      several
        ? {
            name: name.trim(),
            base: null,
            taskId: taskId || null,
            agent,
            serviceIds: chosen.map((r) => r.serviceId),
            bases: Object.fromEntries(
              chosen.flatMap((r) => {
                const picked = repoBases[r.serviceId];
                return picked ? [[r.serviceId, picked] as const] : [];
              }),
            ),
          }
        : { name: name.trim(), base: base || null, taskId: taskId || null, agent, serviceId },
    );
    setBusy(false);
    if (ok) onClose();
  }

  const branch = slug(name.trim() || task?.title || '') || 'session';
  // MCP diet: each new session's agent starts its own copy of every unshared stdio server.
  const [sharing] = useMcpSharing(project.id);
  const mcp = mcpLoad(sharing);
  const nth = mcp.sessions + 1;
  const field =
    'h-8 rounded-control border border-border-strong bg-panel px-2 text-[13px] hover:border-faint/60 focus:border-accent focus:outline-none';

  return (
    <Sheet title="New session" onClose={onClose} onSubmit={() => void submit()}>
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
      {repos.length > 1 && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-xs text-muted">{several ? 'Repositories' : 'Repository'}</legend>
          <div className={`grid gap-1.5 ${repos.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
            {repos.map((r) => {
              const on = chosen.some((c) => c.serviceId === r.serviceId);
              return (
                <button
                  key={r.path}
                  type="button"
                  aria-pressed={on}
                  disabled={r.serviceId === null}
                  title={`${r.path}${on ? '' : ' · pick several for a multi-repo session'}`}
                  onClick={() => r.serviceId && toggleRepo(r.serviceId)}
                  className={`flex h-8 min-w-0 press items-center justify-center gap-1.5 rounded-control border px-2 text-[13px] transition-colors duration-100 ${
                    on
                      ? 'border-accent bg-accent/10 text-foreground'
                      : 'border-border text-muted hover:bg-hover hover:text-foreground'
                  }`}
                >
                  <GitBranchIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{r.name}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      {several ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-xs text-muted">Start from</legend>
          {chosen.map((r) => (
            <label key={r.serviceId} className="flex items-center gap-2">
              <span className="w-28 shrink-0 truncate text-[13px] text-muted">{r.name}</span>
              <select
                aria-label={`${r.name} starts from`}
                value={repoBases[r.serviceId] ?? ''}
                onChange={(e) => setRepoBases((b) => ({ ...b, [r.serviceId]: e.target.value }))}
                className={`${field} min-w-0 flex-1 font-mono`}
              >
                <option value="">Its default branch</option>
                {r.branches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </fieldset>
      ) : (
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">Start from</span>
          <select value={base} onChange={(e) => setBase(e.target.value)} className={`${field} font-mono`}>
            {branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-xs text-muted">Start an agent</legend>
        <div className="grid grid-cols-3 gap-1.5">
          {[null, ...agents].map((kind) => (
            <button
              key={kind ?? 'none'}
              type="button"
              aria-pressed={agent === kind}
              onClick={() => setAgent(kind)}
              className={`flex h-8 press items-center justify-center gap-1.5 rounded-control border text-[13px] transition-colors duration-100 ${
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
      {agent && mcp.unshared > 0 && nth > 2 && (
        <p className="flex items-start gap-2 text-xs text-warning">
          <PlugIcon className="mt-px size-3.5 shrink-0" />
          <span>
            Session {nth}: its agent starts {mcp.unshared} more MCP {mcp.unshared === 1 ? 'server' : 'servers'},{' '}
            {mcp.unshared * nth + (mcp.stdio - mcp.unshared)} in all. Share them between sessions in Skills &amp; MCP.
          </span>
        </p>
      )}
      <p className="flex items-start gap-2 text-xs text-muted">
        <GitBranchIcon className="mt-px size-3.5 shrink-0" />
        {several ? (
          <span>
            Creates the branch <span className="font-mono text-foreground">{branch}</span> in each repository, side by
            side in{' '}
            <span className="font-mono text-foreground">
              {shortPath(groupRoot(data.root, project))}/{branch}
            </span>
            {agent && `, then opens ${agentName(agent)} there in Terminal${task ? ' with the task' : ''}`}.
          </span>
        ) : (
          <span>
            Creates the branch <span className="font-mono text-foreground">{branch}</span> in{' '}
            <span className="font-mono text-foreground">
              {shortPath(repo?.root ?? data.root)}/{branch}
            </span>
            {agent && `, then opens ${agentName(agent)} there in Terminal${task ? ' with the task' : ''}`}.
          </span>
        )}
      </p>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy || !base}>
          {busy ? 'Creating…' : 'Create session'}
        </Button>
      </div>
    </Sheet>
  );
}

/** Sent with a project's id when its sessions change elsewhere (a new one, an import, a rename in the sidebar). */
export const SESSIONS_CHANGED = 'ava-sessions-changed';

/** Runs a change to the sessions, `gone` leaving the list at once; a failure says why in a toast. */
type RunSessions = (error: string, task: () => Promise<unknown>, gone?: string[]) => Promise<void>;

/**
 * A session's menu, in the sidebar, as Orca's and VS Code's: start an agent in it, open it
 * elsewhere, rename it (where `onRename` is given), copy its path or branch, then remove it, asked first.
 */
export function useSessionMenu(
  project: Project,
  run: RunSessions,
  onRename?: (session: Session) => void,
): { menu: (session: Session) => MenuItem[]; remove: (session: Session, deleteBranch: boolean) => Promise<void> } {
  const installed = useInstalledAgents();
  const { confirm } = useOverlay();

  /** A multi-repo session grows by a repository of the project (a worktree on its branch), or drops one. */
  function repoItems(session: Session): MenuItem[] {
    const members = session.members;
    if (!members || session.missing) return [];
    const inside = new Set(members.map((m) => m.serviceId));
    const add = clonedServices(project)
      .filter((s) => !inside.has(s.id))
      .map((s) => ({
        label: `Add ${s.name}`,
        onSelect: () =>
          void run(`Couldn’t add ${s.name}`, () => api.addSessionRepo(project.id, session.path, s.id, null)),
      }));
    const drop =
      members.length > 1
        ? members.map((m) => ({
            label: `Remove ${m.name}…`,
            danger: true,
            onSelect: () => void dropRepo(session, m),
          }))
        : [];
    return [...add, ...(add.length && drop.length ? ['separator' as const] : []), ...drop, 'separator'];
  }

  async function dropRepo(session: Session, member: Session) {
    const lost = member.changes > 0 ? ` Its ${plural(member.changes, 'uncommitted change')} will be lost.` : '';
    const ok = await confirm({
      title: `Remove ${member.name} from ${session.name}?`,
      body: `Its folder in the session is deleted; the branch ${member.branch ?? ''} stays in ${member.name}.${lost}`,
      confirmLabel: 'Remove repository',
      danger: true,
    });
    if (ok)
      await run(`Couldn’t remove ${member.name}`, () =>
        api.removeSessionRepo(project.id, session.path, member.path, false),
      );
  }

  async function remove(session: Session, deleteBranch: boolean) {
    const lost = session.changes > 0 ? ` Its ${plural(session.changes, 'uncommitted change')} will be lost.` : '';
    const repos = session.members?.length ?? 0;
    if (repos > 0) {
      const ok = await confirm({
        title: deleteBranch ? `Remove ${session.name} and its branches?` : `Remove ${session.name}?`,
        body: `The folders of its ${repos} ${repos === 1 ? 'repository' : 'repositories'} are deleted${deleteBranch ? `, with the branch ${session.branch ?? ''} in each` : `; the branch ${session.branch ?? ''} stays in each`}.${lost}`,
        confirmLabel: deleteBranch ? 'Remove session and branches' : 'Remove session',
        danger: true,
      });
      if (ok)
        await run('Couldn’t remove the session', () => api.removeSession(project.id, session.path, deleteBranch), [
          session.path,
        ]);
      return;
    }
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
    ...repoItems(session),
    ...(session.id !== null && !session.missing
      ? [
          { label: 'Ask aside…', onSelect: () => openSessionPanel(project.id, session.path, 'aside') },
          {
            label: session.goal ? 'Goal, ports and database…' : 'Set a goal…',
            onSelect: () => openSessionPanel(project.id, session.path, 'session'),
          },
          'separator' as const,
        ]
      : []),
    {
      label: 'Open in new window',
      shortcut: commandShortcut('popOutSession'),
      disabled: session.missing,
      onSelect: () => void requestPopout({ projectId: project.id, session: session.path }),
    },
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
    { label: `Show in ${FILE_MANAGER}`, disabled: session.missing, onSelect: () => void revealItemInDir(session.path) },
    'separator',
    ...(onRename && session.id !== null ? [{ label: 'Rename…', onSelect: () => onRename(session) }] : []),
    { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(session.path) },
    ...(session.branch
      ? [{ label: 'Copy branch name', onSelect: () => void navigator.clipboard.writeText(session.branch ?? '') }]
      : []),
    'separator',
    { label: 'Remove…', danger: true, onSelect: () => void remove(session, false) },
    ...(session.branch
      ? [
          {
            label: session.members ? 'Remove with its branches…' : 'Remove with its branch…',
            danger: true,
            onSelect: () => void remove(session, true),
          },
        ]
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

/** Where a project's multi-repo sessions go, `~/ava/sessions/<project folder>`, from a repository's sessions folder. */
function groupRoot(root: string, project: Project): string {
  const sessions = root.replace(/\/[^/]+\/?$/, '');
  return `${sessions}/${project.path?.split('/').pop() ?? 'project'}`;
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
