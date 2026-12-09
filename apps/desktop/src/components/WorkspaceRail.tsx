import { FolderGit2, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { type Project, type ProjectSessions, api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { reportActivity } from '@/lib/presence';
import { useSessionStates } from '@/lib/sessionActivity';
import { sessionState } from '@/lib/sessionState';

import { ProviderIcon } from './ProviderIcon';
import { IconButton } from './ui';

/**
 * The project's worktrees on the left, as Orca lists its workspaces: the project's folder, then each session. The one
 * chosen is where the explorer, the Code tab, search, problems and new terminals work.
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

export function WorkspaceRail({
  project,
  onChoose,
  onNewSession,
  onImport,
  agents = new Set(),
}: {
  project: Project;
  /** The folders an agent's terminal is open in. */
  agents?: ReadonlySet<string>;
  onChoose: (path: string | null) => void;
  onNewSession: () => void;
  /** Shows the worktrees made outside AVA, to bring them in. */
  onImport?: () => void;
}) {
  const [data, setData] = useState<ProjectSessions | null>(() => peek(`sessions:${project.id}`));

  const load = useCallback(async () => {
    if (!project.path) return;
    try {
      setData(keep(`sessions:${project.id}`, await api.projectSessions(project.id)));
    } catch {
      setData(null);
    }
  }, [project.id, project.path]);

  useEffect(() => {
    void load();
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(() => document.hasFocus() && void load(), 15_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [load]);

  const current = project.workspace;
  const states = useSessionStates();
  const status = (path: string | null): Status => {
    if (!path || !agents.has(path)) return 'stopped';
    const state = states.get(path);
    if (state?.working) return 'working';
    return state?.news ? 'news' : 'waiting';
  };
  // Discord's presence: the branch worked on.
  useEffect(() => {
    if (!data) return;
    const branch = current ? data.sessions.find((s) => s.path === current)?.branch : data.branch;
    reportActivity({ branch: branch ?? null });
  }, [data, current]);
  const visible = (data?.sessions ?? []).filter((s) => !s.missing && s.path !== project.path);
  // Worktrees AVA did not open stay out until imported, from the Sessions tab.
  const sessions = visible.filter((s) => s.id !== null);
  const outside = visible.length - sessions.length;

  return (
    <aside aria-label="Sessions" className="flex w-56 shrink-0 flex-col border-r border-border bg-window/40">
      <header className="flex h-9 shrink-0 items-center gap-1 pr-1.5 pl-3">
        <span className="flex-1 text-xs font-medium text-muted">Sessions</span>
        <IconButton label="New session" onClick={onNewSession}>
          <Plus className="size-4" />
        </IconButton>
      </header>
      <div
        role="listbox"
        aria-label="Where to work"
        className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-1.5 pb-2"
      >
        <Item
          selected={current === null}
          onSelect={() => onChoose(null)}
          icon={<FolderGit2 className="size-4 text-muted" />}
          name={project.path?.split('/').pop() ?? project.name}
          branch={data?.branch ?? null}
          detail="Project folder"
          status={status(project.path)}
        />
        {sessions.map((session) => {
          const state = sessionState(session, data?.defaultBranch ?? null);
          return (
            <Item
              key={session.path}
              selected={current === session.path}
              onSelect={() => onChoose(session.path)}
              icon={
                session.agent ? (
                  <ProviderIcon kind={session.agent} className="size-4" />
                ) : (
                  <state.Icon className={`size-4 ${state.tone}`} />
                )
              }
              name={session.name}
              branch={session.branch}
              branchIcon={session.agent && state.title ? <state.Icon className={`size-3 ${state.tone}`} /> : null}
              branchTone={state.branchTone}
              title={state.title ?? undefined}
              status={status(session.path)}
              changes={session.changes}
              ahead={session.ahead}
              behind={session.behind}
            />
          );
        })}
        {!data &&
          [0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-2 px-2 py-2" aria-hidden>
              <div className="skeleton size-4 rounded" />
              <div className="flex flex-1 flex-col gap-1.5">
                <div className="skeleton h-2.5 w-24 rounded" />
                <div className="skeleton h-2 w-16 rounded" />
              </div>
            </div>
          ))}
        {outside > 0 && onImport && (
          <button
            type="button"
            onClick={onImport}
            className="mx-1 mt-2 rounded-md border border-dashed border-border px-2 py-1.5 text-left text-xs text-muted transition-colors duration-100 hover:border-accent hover:text-foreground"
          >
            {outside === 1 ? 'A worktree' : `${outside} worktrees`} started outside AVA · Bring in…
          </button>
        )}
        {data && sessions.length === 0 && (
          <p className="px-2 pt-3 text-xs leading-relaxed text-faint">
            No session yet. A session is a branch in a folder of its own, where an agent works without touching the
            project&rsquo;s folder.
          </p>
        )}
      </div>
    </aside>
  );
}

function Item({
  selected,
  onSelect,
  icon,
  name,
  branch,
  detail,
  branchIcon = null,
  branchTone = '',
  title,
  changes = 0,
  ahead = 0,
  behind = 0,
  status = 'stopped',
}: {
  status?: Status;
  selected: boolean;
  onSelect: () => void;
  icon: React.ReactNode;
  name: string;
  branch: string | null;
  detail?: string;
  /** The branch's state, beside its name, when the main icon is the agent's. */
  branchIcon?: React.ReactNode;
  branchTone?: string;
  title?: string;
  changes?: number;
  ahead?: number;
  behind?: number;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      title={title}
      onClick={onSelect}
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
          {branchIcon}
          <span className={`truncate ${branchTone}`}>{branch ?? detail ?? 'detached'}</span>
          {changes > 0 && <span className="shrink-0 text-warning">{changes}●</span>}
          {ahead > 0 && <span className="shrink-0">↑{ahead}</span>}
          {behind > 0 && <span className="shrink-0">↓{behind}</span>}
        </span>
      </span>
    </button>
  );
}
