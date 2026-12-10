import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { FolderGit2, Plus } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';

import { type AgentKind, type Project, type ProjectSessions, type Session, api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { optimistic } from '@/lib/optimistic';
import { reportActivity } from '@/lib/presence';
import { useSessionStates } from '@/lib/sessionActivity';
import { sessionState } from '@/lib/sessionState';

import { Creature, type CreatureState } from './Creature';
import { type MenuItem, useOverlay } from './Overlay';
import { SESSIONS_CHANGED, useSessionMenu } from './SessionsView';
import { IconButton, Input } from './ui';

/**
 * The project's sessions in the sidebar, as creatures: the project's folder, then each session (a worktree). The one
 * chosen is where the explorer, the Code tab, search, problems and new terminals work. Folded into the code
 * session's rail (`compact`), they are the creatures alone, their names in the tooltip.
 */
type Status = 'working' | 'waiting' | 'news' | 'stopped';

const STATUS_LABELS: Record<Status, string> = {
  working: 'The agent is working',
  waiting: 'The agent waits for you',
  news: 'Something new from the agent',
  stopped: 'No agent running',
};

/** The creature's eyes for each status: news is what waits for you, and the one state that pulses. */
const STATUS_STATES: Record<Status, CreatureState> = {
  working: 'working',
  waiting: 'done',
  news: 'waiting',
  stopped: 'idle',
};

export function WorkspaceRail({
  project,
  onChoose,
  onNewSession,
  onImport,
  agents = new Map(),
  compact = false,
}: {
  project: Project;
  /** The code session's rail: creatures only. */
  compact?: boolean;
  /** The folders an agent's terminal or chat is open in, and that agent. */
  agents?: ReadonlyMap<string, AgentKind | null>;
  onChoose: (path: string | null) => void;
  onNewSession: () => void;
  /** Shows the worktrees made outside AVA, to bring them in. */
  onImport?: () => void;
}) {
  const key = `sessions:${project.id}`;
  const [data, setData] = useState<ProjectSessions | null>(() => peek(key));
  // Bumped by every read and every change: an answer that comes back after either is stale and dropped. Reading the
  // sessions runs git in each worktree and can take seconds: a read begun before a rename brought the old name back.
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!project.path) return;
    const ask = ++asked.current;
    try {
      const answer = await api.projectSessions(project.id);
      if (ask === asked.current) setData(keep(key, answer));
    } catch {
      if (ask === asked.current) setData(null);
    }
  }, [key, project.id, project.path]);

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
  // The session whose name is being edited, by its path.
  const [renaming, setRenaming] = useState<string | null>(null);

  /** A change to the sessions: `gone` leaves the list at once, a failure brings it back with a toast. */
  async function run(error: string, task: () => Promise<unknown>, gone: string[] = []) {
    const before = data;
    await optimistic({
      apply: () => {
        if (!gone.length) return;
        asked.current += 1;
        setData((d) => d && { ...d, sessions: d.sessions.filter((s) => !gone.includes(s.path)) });
        if (current && gone.includes(current)) onChoose(null);
      },
      call: task,
      rollback: () => setData(before),
      error,
    });
    await load();
  }
  const { menu: sessionMenu } = useSessionMenu(project, run, (s) => setRenaming(s.path));

  function rename(session: Session, name: string) {
    setRenaming(null);
    const next = name.trim();
    if (!next || next === session.name) return;
    const before = data;
    const after = data && {
      ...data,
      sessions: data.sessions.map((s) => (s.path === session.path ? { ...s, name: next } : s)),
    };
    // Saved, the Sessions tab, if open, reads the cache then the backend again.
    const told = () => window.dispatchEvent(new CustomEvent(SESSIONS_CHANGED, { detail: project.id }));
    void optimistic({
      // The cache too, so the sidebar painted again (another project and back, a relaunch) shows the new name.
      apply: () => {
        asked.current += 1;
        setData(after && keep(key, after));
      },
      call: () => api.renameSession(project.id, session.path, next),
      commit: () => {
        told();
        void load();
      },
      rollback: () => {
        setData(before && keep(key, before));
        told();
      },
      error: 'Couldn’t rename the session',
    });
  }

  const folderMenu = (): MenuItem[] => [
    { label: 'Open', onSelect: () => onChoose(null) },
    'separator',
    ...(project.path
      ? [
          { label: 'Show in Finder', onSelect: () => void revealItemInDir(project.path ?? '') },
          'separator' as const,
          { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(project.path ?? '') },
        ]
      : []),
    ...(data?.branch
      ? [{ label: 'Copy branch name', onSelect: () => void navigator.clipboard.writeText(data.branch ?? '') }]
      : []),
  ];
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

  const folderName = project.path?.split('/').pop() ?? project.name;

  return (
    <section aria-label="Sessions" className={compact ? 'flex flex-col items-center' : 'flex flex-col'}>
      {!compact && (
        <header className="flex items-center justify-between px-2 pt-3.5 pb-1.5 text-[11px] font-medium text-faint">
          <span>Sessions</span>
          <IconButton label="New session" size="sm" onClick={onNewSession}>
            <Plus className="size-3.5!" />
          </IconButton>
        </header>
      )}
      <div
        role="listbox"
        aria-label="Where to work"
        className={compact ? 'flex flex-col items-center gap-1' : 'grid grid-cols-3 gap-0.5 px-0.5'}
      >
        <Item
          compact={compact}
          selected={current === null}
          onSelect={() => onChoose(null)}
          kind={agents.get(project.path ?? '') ?? null}
          folder
          name={folderName}
          title={[folderName, data?.branch ?? 'Project folder'].join(' · ')}
          status={status(project.path)}
          menu={folderMenu}
        />
        {sessions.map((session) => {
          const state = sessionState(session, data?.defaultBranch ?? null);
          if (renaming === session.path) {
            return <RenameItem key={session.path} name={session.name} onDone={(name) => rename(session, name)} />;
          }
          const counts = [
            session.changes > 0 ? `${session.changes} changed` : '',
            session.ahead > 0 ? `↑${session.ahead}` : '',
            session.behind > 0 ? `↓${session.behind}` : '',
          ].filter(Boolean);
          return (
            <Item
              key={session.path}
              compact={compact}
              selected={current === session.path}
              onSelect={() => onChoose(session.path)}
              kind={session.agent ?? agents.get(session.path) ?? null}
              name={session.name}
              title={[session.name, session.branch ?? 'detached', state.title, ...counts].filter(Boolean).join(' · ')}
              status={status(session.path)}
              menu={() => [
                { label: 'Open', onSelect: () => onChoose(session.path) },
                'separator' as const,
                ...sessionMenu(session),
              ]}
            />
          );
        })}
        {!data &&
          [0, 1].map((i) => (
            <div key={i} className="flex flex-col items-center gap-1.5 py-2" aria-hidden>
              <div className="skeleton size-[30px] rounded-[10px]" />
              {!compact && <div className="skeleton h-2 w-12 rounded" />}
            </div>
          ))}
        {!compact && (
          <button
            type="button"
            onClick={onNewSession}
            className="flex press flex-col items-center gap-1 rounded-[10px] px-0.5 pt-2 pb-1.5 text-[11px] leading-[15px] text-faint hover:bg-hover hover:text-foreground"
          >
            <span className="grid size-[30px] place-items-center rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
              <Plus className="size-3.5" />
            </span>
            <span className="min-h-[30px]">New</span>
          </button>
        )}
      </div>
      {!compact && outside > 0 && onImport && (
        <button
          type="button"
          onClick={onImport}
          className="mx-2 mt-2 rounded-control px-2 py-1.5 text-left text-xs text-muted shadow-[inset_0_0_0_1px_var(--color-border)] transition-colors duration-100 hover:text-foreground"
        >
          {outside === 1 ? 'A worktree' : `${outside} worktrees`} started outside AVA · Bring in…
        </button>
      )}
      {!compact && data && sessions.length === 0 && (
        <p className="px-2 pt-2 text-xs leading-relaxed text-faint">
          A session is a branch in a folder of its own, where an agent works without touching the project&rsquo;s
          folder.
        </p>
      )}
    </section>
  );
}

function Item({
  compact,
  selected,
  onSelect,
  kind,
  folder = false,
  name,
  title,
  status,
  menu,
}: {
  compact: boolean;
  status: Status;
  /** Its menu: on a right click, the context-menu key or Shift+F10. */
  menu: () => MenuItem[];
  selected: boolean;
  onSelect: () => void;
  /** The session's agent, for its creature's colour. */
  kind: AgentKind | null;
  /** The project's own folder: a folder unless an agent works there. */
  folder?: boolean;
  name: string;
  title: string;
}) {
  const { openMenu, menuKey } = useOverlay();
  const ring = selected ? 'var(--ava-selected)' : 'var(--ava-glass-ring)';
  const mark =
    folder && status === 'stopped' ? (
      <span className="grid size-[30px] shrink-0 place-items-center rounded-[10px] bg-hover text-muted">
        <FolderGit2 className="size-4" />
      </span>
    ) : (
      <Creature
        kind={kind}
        state={STATUS_STATES[status]}
        size={compact ? 26 : 30}
        pulse={status === 'news'}
        ring={ring}
        title={`${title} · ${STATUS_LABELS[status]}`}
      />
    );
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-label={name}
      title={compact ? title : undefined}
      onClick={onSelect}
      onContextMenu={(e) => openMenu(e, menu())}
      onKeyDown={(e) => menuKey(e, menu)}
      className={`flex press flex-col items-center rounded-[10px] text-[11px] leading-[15px] ${
        compact ? 'p-1' : 'gap-1 px-0.5 pt-2 pb-1.5'
      } ${
        selected
          ? 'bg-selected text-foreground shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)]'
          : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
    >
      {mark}
      {!compact && (
        <span title={title} className="line-clamp-2 min-h-[30px] max-w-full text-center break-words">
          {name}
        </span>
      )}
    </button>
  );
}

/** A session's name being edited in place: Enter or leaving keeps it, Escape puts the old one back. */
function RenameItem({ name, onDone }: { name: string; onDone: (name: string) => void }) {
  const [value, setValue] = useState(name);
  // Once: Enter or Escape, then the blur of the field going away.
  const done = useRef(false);
  const finish = (next: string) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    finish(value);
  };
  return (
    <form onSubmit={submit} className="col-span-3 px-1 py-1">
      <Input
        autoFocus
        aria-label="Session name"
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => finish(value)}
        onKeyDown={(e) => e.key === 'Escape' && finish(name)}
        className="h-8 w-full text-[13px]"
      />
    </form>
  );
}
