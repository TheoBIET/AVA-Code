import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { ChevronRight, FolderGit2, GitBranch, Plus } from 'lucide-react';
import { type MouseEvent, useCallback, useEffect, useState } from 'react';

import { AGENT_NAMES, type Project, type ProjectSessions, type Session, api, errorMessage } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { reportActivity } from '@/lib/presence';
import { useSessionStates } from '@/lib/sessionActivity';

import { NewSessionDialog, useInstalledAgents } from './NewSessionDialog';
import { useOverlay } from './Overlay';
import { ProjectLogo } from './ProjectLogo';
import { ProviderIcon } from './ProviderIcon';
import { IconButton } from './ui';

/**
 * Every project's worktrees on the left, as Orca lists its workspaces: the open project first, always unfolded, then
 * the others, each folded or not. The one chosen is where the explorer, the Code tab, search, problems and new
 * terminals work; choosing one of another project opens that project there.
 */
type Status = 'working' | 'waiting' | 'news' | 'stopped';

const STATUS_LABELS: Record<Status, string> = {
  working: 'The agent is working',
  waiting: 'The agent waits for you',
  news: 'Something new from the agent',
  stopped: 'No agent running',
};

const STATUS_DOTS: Record<Exclude<Status, 'stopped'>, string> = {
  working: 'animate-pulse bg-success',
  waiting: 'bg-success/60',
  news: 'bg-accent',
};

const FOLDED_KEY = 'ava.sessions.folded';

/** Which projects are folded in the list, remembered. */
function useFolded() {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => {
    try {
      const list: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]');
      return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  });
  const toggle = (id: string) =>
    setFolded((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      localStorage.setItem(FOLDED_KEY, JSON.stringify([...next]));
      return next;
    });
  return [folded, toggle] as const;
}

export function WorkspaceRail({
  project,
  projects,
  active,
  onChoose,
  onOpenSession,
  agents = new Set(),
}: {
  project: Project;
  /** All the projects: the others' sessions show below this one's. */
  projects: Project[];
  /** On screen: only then are the other projects' sessions read. */
  active: boolean;
  /** The folders an agent's terminal is open in. */
  agents?: ReadonlySet<string>;
  onChoose: (path: string | null) => void;
  /** A session (or the folder, `null`) of another project: opens that project there. */
  onOpenSession: (projectId: string, path: string | null) => void;
}) {
  const [folded, toggle] = useFolded();
  const others = projects.filter((p) => p.id !== project.id && p.path);
  const states = useSessionStates();
  const status = (path: string | null): Status => {
    if (!path || !agents.has(path)) return 'stopped';
    const state = states.get(path);
    if (state?.working) return 'working';
    return state?.news ? 'news' : 'waiting';
  };

  return (
    <aside aria-label="Sessions" className="flex w-60 shrink-0 flex-col border-r border-border bg-window/40">
      <header className="flex h-9 shrink-0 items-center gap-1 pr-1.5 pl-3">
        <span className="flex-1 text-xs font-medium text-muted">Sessions</span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1.5 pb-3">
        <ProjectSessionsGroup
          project={project}
          current
          live={active}
          folded={false}
          status={status}
          onChoose={onChoose}
        />
        {others.map((p) => (
          <ProjectSessionsGroup
            key={p.id}
            project={p}
            current={false}
            live={active && !folded.has(p.id)}
            folded={folded.has(p.id)}
            onToggle={() => toggle(p.id)}
            status={() => 'stopped'}
            onChoose={(path) => onOpenSession(p.id, path)}
          />
        ))}
      </div>
    </aside>
  );
}

/** One project's folder and sessions, under its name; the open project's cannot fold. */
function ProjectSessionsGroup({
  project,
  current,
  live,
  folded,
  onToggle,
  status,
  onChoose,
}: {
  project: Project;
  current: boolean;
  /** Read now and every 15 seconds (only the open project polls). */
  live: boolean;
  folded: boolean;
  onToggle?: () => void;
  status: (path: string | null) => Status;
  onChoose: (path: string | null) => void;
}) {
  const [data, setData] = useState<ProjectSessions | null>(() => peek(`sessions:${project.id}`));
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const installed = useInstalledAgents();
  const { openMenu, confirm } = useOverlay();

  const load = useCallback(async () => {
    if (!project.path) return;
    try {
      setData(keep(`sessions:${project.id}`, await api.projectSessions(project.id)));
    } catch {
      setData(null);
    }
  }, [project.id, project.path]);

  useEffect(() => {
    if (!live) return undefined;
    void load();
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    const timer = current ? window.setInterval(() => document.hasFocus() && void load(), 15_000) : undefined;
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [load, live, current]);

  // Discord's presence: the branch worked on, in the open project.
  const here = current ? project.workspace : undefined;
  useEffect(() => {
    if (!current || !data) return;
    const branch = here ? data.sessions.find((s) => s.path === here)?.branch : data.branch;
    reportActivity({ branch: branch ?? null });
  }, [data, here, current]);

  async function run(task: () => Promise<unknown>) {
    try {
      setError(null);
      await task();
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function remove(session: Session, deleteBranch: boolean) {
    const lost = session.changes > 0 ? ` Its ${session.changes} uncommitted change(s) will be lost.` : '';
    const ok = await confirm({
      title: deleteBranch ? `Remove ${session.name} and its branch?` : `Remove ${session.name}?`,
      body: deleteBranch
        ? `Its folder and the branch ${session.branch ?? ''} are deleted, with commits that are on no other branch.${lost}`
        : `Its folder is deleted; the branch ${session.branch ?? ''} stays, to pick up again or merge.${lost}`,
      confirmLabel: deleteBranch ? 'Remove session and branch' : 'Remove session',
      danger: true,
    });
    if (ok) await run(() => api.removeSession(project.id, session.path, deleteBranch));
  }

  function menu(event: MouseEvent, session: Session) {
    event.preventDefault();
    openMenu(event, [
      ...installed.map((kind) => ({
        label: `Open ${AGENT_NAMES[kind]}`,
        onSelect: () => void run(() => api.sessionAgent(project.id, session.path, kind)),
      })),
      'separator',
      { label: 'Open in editor', onSelect: () => void run(() => api.openSession(project.id, session.path, 'editor')) },
      {
        label: 'Open in Terminal',
        onSelect: () => void run(() => api.openSession(project.id, session.path, 'terminal')),
      },
      { label: 'Show in Finder', onSelect: () => void revealItemInDir(session.path) },
      'separator',
      { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(session.path) },
      ...(session.branch
        ? [{ label: 'Copy branch name', onSelect: () => void navigator.clipboard.writeText(session.branch ?? '') }]
        : []),
      'separator',
      { label: 'Remove…', danger: true, onSelect: () => void remove(session, false) },
      ...(session.branch
        ? [{ label: 'Remove with its branch…', danger: true, onSelect: () => void remove(session, true) }]
        : []),
    ]);
  }

  const visible = (data?.sessions ?? []).filter((s) => !s.missing && s.path !== project.path);
  // Worktrees AVA did not open stay out until brought in.
  const sessions = visible.filter((s) => s.id !== null);
  const outside = visible.filter((s) => s.id === null);
  const workspace = current ? project.workspace : undefined;
  const canCreate = Boolean(data?.repository && data.hasCommits);

  return (
    <section className="flex flex-col gap-px">
      <div className="group/head flex h-8 items-center gap-1.5 pr-1 pl-1.5">
        {current ? (
          <span className="grid size-4 place-items-center" aria-hidden />
        ) : (
          <button
            type="button"
            aria-label={folded ? `Unfold ${project.name}` : `Fold ${project.name}`}
            aria-expanded={!folded}
            onClick={onToggle}
            className="grid size-4 place-items-center rounded text-faint hover:text-foreground"
          >
            <ChevronRight className={`size-3.5 transition-transform duration-150 ${folded ? '' : 'rotate-90'}`} />
          </button>
        )}
        <ProjectLogo project={project} loading={false} className="size-4 rounded-[5px] bg-active text-[8px]" />
        <button
          type="button"
          onClick={onToggle}
          disabled={current}
          className={`min-w-0 flex-1 truncate text-left text-xs font-medium ${current ? 'text-foreground' : 'text-muted hover:text-foreground'}`}
        >
          {project.name}
        </button>
        {!folded && (
          <IconButton
            label={`New session in ${project.name}`}
            disabled={!canCreate}
            onClick={() => setCreating(true)}
            className={current ? '' : 'opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100'}
          >
            <Plus className="size-3.5" />
          </IconButton>
        )}
      </div>
      {!folded && (
        <div role="listbox" aria-label={`Where to work in ${project.name}`} className="flex flex-col gap-px">
          <Item
            selected={current && workspace === null}
            onSelect={() => onChoose(null)}
            icon={<FolderGit2 className="size-4 text-muted" />}
            name={project.path?.split('/').pop() ?? project.name}
            branch={data?.branch ?? null}
            detail="Project folder"
            status={status(project.path)}
          />
          {sessions.map((session) => (
            <Item
              key={session.path}
              selected={current && workspace === session.path}
              onSelect={() => onChoose(session.path)}
              onContextMenu={(e) => menu(e, session)}
              icon={
                session.agent ? (
                  <ProviderIcon kind={session.agent} className="size-4" />
                ) : (
                  <GitBranch className="size-4 text-muted" />
                )
              }
              name={session.name}
              branch={session.branch}
              status={status(session.path)}
              changes={session.changes}
              ahead={session.ahead}
              behind={session.behind}
            />
          ))}
          {!data && current && (
            <div className="flex items-center gap-2 px-2 py-2" aria-hidden>
              <div className="skeleton size-4 rounded" />
              <div className="flex flex-1 flex-col gap-1.5">
                <div className="skeleton h-2.5 w-24 rounded" />
                <div className="skeleton h-2 w-16 rounded" />
              </div>
            </div>
          )}
          {outside.length > 0 && (
            <button
              type="button"
              onClick={() =>
                void run(() =>
                  api.importSessions(
                    project.id,
                    outside.map((s) => s.path),
                  ),
                )
              }
              title={outside.map((s) => s.branch ?? s.name).join(', ')}
              className="mx-1 mt-1 rounded-md border border-dashed border-border px-2 py-1.5 text-left text-xs text-muted transition-colors duration-100 hover:border-accent hover:text-foreground"
            >
              {outside.length === 1 ? 'A worktree' : `${outside.length} worktrees`} started outside AVA · Bring in
            </button>
          )}
          {error && <p className="px-2 pt-1 text-xs text-danger">{error}</p>}
        </div>
      )}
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
              setError(errorMessage(e));
              return false;
            }
          }}
          onClose={() => setCreating(false)}
        />
      )}
    </section>
  );
}

function Item({
  selected,
  onSelect,
  onContextMenu,
  icon,
  name,
  branch,
  detail,
  changes = 0,
  ahead = 0,
  behind = 0,
  status = 'stopped',
}: {
  status?: Status;
  selected: boolean;
  onSelect: () => void;
  onContextMenu?: (event: MouseEvent) => void;
  icon: React.ReactNode;
  name: string;
  branch: string | null;
  detail?: string;
  changes?: number;
  ahead?: number;
  behind?: number;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      className={`flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-100 ${
        selected ? 'bg-active text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
    >
      <span className="relative mt-0.5 shrink-0">
        {icon}
        {status !== 'stopped' && (
          <span
            title={STATUS_LABELS[status]}
            aria-label={STATUS_LABELS[status]}
            className={`absolute -right-1 -bottom-1 size-2 rounded-full ring-2 ring-window ${STATUS_DOTS[status]}`}
          />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] font-medium">{name}</span>
        <span className="flex items-center gap-1.5 text-[11px] text-faint tabular-nums">
          <span className="truncate">{branch ?? detail ?? 'detached'}</span>
          {changes > 0 && <span className="shrink-0 text-warning">{changes}●</span>}
          {ahead > 0 && <span className="shrink-0">↑{ahead}</span>}
          {behind > 0 && <span className="shrink-0">↓{behind}</span>}
        </span>
      </span>
    </button>
  );
}

/** A session of a project to open once that project is on screen: it may not be mounted yet. */
const pending = new Map<string, string | null>();

export function requestWorkspace(projectId: string, path: string | null) {
  pending.set(projectId, path);
  window.dispatchEvent(new CustomEvent(WORKSPACE_EVENT, { detail: projectId }));
}

/** The session asked for this project, once. */
export function takeWorkspaceRequest(projectId: string): { path: string | null } | null {
  if (!pending.has(projectId)) return null;
  const path = pending.get(projectId) ?? null;
  pending.delete(projectId);
  return { path };
}

export const WORKSPACE_EVENT = 'ava:workspace-request';
