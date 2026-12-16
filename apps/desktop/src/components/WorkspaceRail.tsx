import {
  FlowArrowIcon,
  FolderIcon,
  FolderMinusIcon,
  FolderOpenIcon,
  LinkSimpleHorizontalIcon,
  RobotIcon,
} from '@getnothing/icons';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';

import { type Activity, useActivity, useLimitHits } from '@/lib/activity';
import {
  type AgentKind,
  type Bot,
  type Delegation,
  type Project,
  type ProjectSessions,
  type PullCi,
  type Service,
  type Session,
  type SessionLink,
  type SessionOrigin,
  type SubagentCount,
  api,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { pullOfBranch, pullTitle, usePulls } from '@/lib/ci';
import { DELEGATION_WORDS, type Nested, childLabel, isLive, nest, useDelegations } from '@/lib/delegations';
import { authorColor, useDesignActivity } from '@/lib/design/activity';
import { foregroundInterval } from '@/lib/interval';
import { useFallbacks } from '@/lib/limits';
import { optimistic } from '@/lib/optimistic';
import { FILE_MANAGER } from '@/lib/platform';
import { reportActivity } from '@/lib/presence';
import { pullLabel } from '@/lib/pulls';
import { clonedServices } from '@/lib/repos';
import { useSessionStates } from '@/lib/sessionActivity';
import { linkLabel, linkTitle, linkWords } from '@/lib/sessionLinks';
import {
  ORIGIN_WORDS,
  type Row,
  SESSION_FILTERS,
  type SessionFilter,
  type Tier,
  arrange,
  blocksOf,
  filterCounts,
  originOf,
  parseFilter,
} from '@/lib/sessionList';
import { sessionState } from '@/lib/sessionState';
import { useSubagentCounts } from '@/lib/subagents';
import { useMemberBot } from '@/lib/workforce';

import { ActivityBadge } from './ActivityBadge';
import { AgentMark, type AgentState } from './AgentMark';
import { CiDot } from './CiStatus';
import { continueItems, continueOn, resumeItems } from './LimitHandover';
import { type MenuItem, useOverlay } from './Overlay';
import { ServiceIconView } from './ServiceIcon';
import { SessionFold, SessionGrid, SessionTile, useSessionLook } from './SessionGrid';
import { SESSIONS_CHANGED, useSessionMenu } from './SessionsView';
import { useSidebarFolded } from './SidebarSlot';
import { Input } from './ui';

/**
 * The project's sessions in the sidebar: the project's folder, then each session (a worktree). The one chosen is where
 * the explorer, the Code tab, search, problems and new terminals work. A grid of agent marks or a list of rows (mark,
 * name, branch, state), chosen in the header and remembered; folded into the rail, the marks alone, their names in the
 * tooltip. The sessions with an agent at work or waiting come first, then the recent ones; the idle and merged ones
 * fold into "Inactive" (`lib/sessionList.ts`). Once agents have sessions of their own, a filter shows the user's, the
 * agents' or all, remembered per project with the fold.
 */
type Status = 'working' | 'waiting' | 'news' | 'stopped';

const STATUS_LABELS: Record<Status, string> = {
  working: 'The agent is working',
  waiting: 'The agent waits for you',
  news: 'Something new from the agent',
  stopped: 'No agent running',
};

/** The mark's state for each status: news is what waits for you, and the one state that pulses. */
const STATUS_STATES: Record<Status, AgentState> = {
  working: 'working',
  waiting: 'done',
  news: 'waiting',
  stopped: 'idle',
};

/** The mark's state for a child's delegation, when no terminal of its agent is open. */
const DELEGATION_STATES: Record<Delegation['status'], AgentState> = {
  queued: 'idle',
  running: 'working',
  verifying: 'working',
  reviewing: 'working',
  passed: 'done',
  failed: 'stopped',
  needsYou: 'waiting',
  cancelled: 'idle',
};

/** The state a list row says in words, in its colour. */
const STATUS_WORDS: Record<Exclude<Status, 'stopped'>, { word: string; tone: string }> = {
  working: { word: 'Working', tone: 'text-accent-text' },
  waiting: { word: 'Done', tone: 'text-success' },
  news: { word: 'Needs you', tone: 'text-warning' },
};

export function WorkspaceRail({
  project,
  onChoose,
  onNewSession,
  onImport,
  onMove,
  onRemoveMerged,
  onForgetMissing,
  agents = new Map(),
}: {
  project: Project;
  /** The folders an agent's terminal or chat is open in, and that agent. */
  agents?: ReadonlyMap<string, AgentKind | null>;
  onChoose: (path: string | null) => void;
  onNewSession: () => void;
  /** Shows the worktrees made outside AVA, to bring them in. */
  onImport?: () => void;
  /** Moves the worktrees outside `~/ava` into it. */
  onMove?: () => void;
  /** Removes the sessions merged into the default branch, asked first. */
  onRemoveMerged?: () => void;
  /** Forgets the sessions whose folder is gone, asked first. */
  onForgetMissing?: () => void;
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
    const stop = foregroundInterval(() => void load(), 15_000, { onReturn: false });
    // A session made, imported or removed from the palette or a dialog.
    const onChanged = (e: Event) => e instanceof CustomEvent && e.detail === project.id && void load();
    window.addEventListener(SESSIONS_CHANGED, onChanged);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener(SESSIONS_CHANGED, onChanged);
      stop();
    };
  }, [load, project.id]);

  const current = project.workspace;
  // How many subagents each session's agent launched, and how many run: a small count on its row.
  const subagents = useSubagentCounts(data?.sessions.filter((s) => !s.missing).map((s) => s.path) ?? []);
  const states = useSessionStates();
  const activity = useActivity();
  const botOf = useMemberBot(project);
  const pulls = usePulls();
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
  const delegations = useDelegations(project.id);
  const { confirm } = useOverlay();
  // Leads with no session here whose children are folded away.
  const [folded, setFolded] = useState<string[]>([]);
  // The filter and the inactive fold, remembered per project.
  const filterKey = `ava.sessions.filter:${project.id}`;
  const inactiveKey = `ava.sessions.inactive:${project.id}`;
  const [filterChoice, setFilterChoice] = useState<SessionFilter>(() => parseFilter(localStorage.getItem(filterKey)));
  const [inactiveOpen, setInactiveOpen] = useState(() => localStorage.getItem(inactiveKey) === '1');
  const railFolded = useSidebarFolded();
  // Another project in the same sidebar: its own choices.
  useEffect(() => {
    setFilterChoice(parseFilter(localStorage.getItem(filterKey)));
    setInactiveOpen(localStorage.getItem(inactiveKey) === '1');
  }, [filterKey, inactiveKey]);
  function chooseFilter(next: SessionFilter) {
    if (next === 'all') localStorage.removeItem(filterKey);
    else localStorage.setItem(filterKey, next);
    setFilterChoice(next);
  }
  function toggleInactive() {
    if (inactiveOpen) localStorage.removeItem(inactiveKey);
    else localStorage.setItem(inactiveKey, '1');
    setInactiveOpen(!inactiveOpen);
  }

  /** Stops the live children `of` delegated, asked first. */
  async function stopChildren(of: Delegation[], leadName: string) {
    const live = of.filter((d) => isLive(d.status));
    if (!live.length) return;
    const ok = await confirm({
      title: `Stop ${leadName}’s ${live.length === 1 ? 'child' : `${live.length} children`}?`,
      body: 'Their runs end and their reviews are cancelled. Their worktrees stay.',
      confirmLabel: 'Stop',
      danger: true,
    });
    if (ok)
      await optimistic({
        call: () => Promise.all(live.map((d) => api.cancelDelegation(d.id))),
        error: 'Couldn’t stop the children',
      });
  }

  /** A delegation's own menu items, on its child's session. */
  const delegationMenu = (d: Delegation): MenuItem[] =>
    isLive(d.status)
      ? [
          ...(d.mode === 'interactive' && d.status === 'running'
            ? [
                {
                  label: 'Check its brief now',
                  onSelect: () =>
                    void optimistic({ call: () => api.verifyDelegation(d.id), error: 'Couldn’t check it' }),
                },
              ]
            : []),
          ...(d.status === 'needsYou'
            ? [
                {
                  label: 'Let it go on',
                  onSelect: () => void optimistic({ call: () => api.approveDelegation(d.id), error: 'Couldn’t go on' }),
                },
              ]
            : []),
          { label: 'Stop the delegation…', danger: true, onSelect: () => void stopChildren([d], d.leadName) },
          'separator' as const,
        ]
      : [];

  function rename(session: Session, name: string) {
    setRenaming(null);
    const next = name.trim();
    if (!next || next === session.name) return;
    const before = data;
    const after = data && {
      ...data,
      sessions: data.sessions.map((s) => (s.path === session.path ? { ...s, name: next } : s)),
    };
    // Saved, whatever else shows the sessions reads them again.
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
    { label: 'New session…', onSelect: onNewSession },
    ...(outside > 0 && onImport ? [{ label: 'Bring in worktrees started outside AVA…', onSelect: onImport }] : []),
    ...(misplaced > 0 && onMove ? [{ label: 'Move worktrees into ~/ava…', onSelect: onMove }] : []),
    ...(merged > 0 && onRemoveMerged
      ? [{ label: `Remove merged sessions (${merged})…`, onSelect: onRemoveMerged }]
      : []),
    'separator',
    ...(project.path
      ? [
          { label: `Show in ${FILE_MANAGER}`, onSelect: () => void revealItemInDir(project.path ?? '') },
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
  // Worktrees AVA did not open stay out until imported, from the banner below or the palette.
  const sessions = visible.filter((s) => s.id !== null);
  // Sessions whose agent hit a usage limit: their menu offers to go on with another account or agent.
  const limits = useLimitHits();
  const hits = sessions.flatMap((s) => limits.get(s.path) ?? []);
  const fallbacks = useFallbacks(hits);
  const continueMenu = (path: string, taskId: string | null): MenuItem[] => {
    const hit = limits.get(path);
    if (!hit) return [];
    return [
      ...resumeItems(hit),
      ...continueItems(fallbacks.get(path) ?? [], (to) => void continueOn(hit, to, project.id, taskId), true),
      'separator',
    ];
  };
  const outside = visible.length - sessions.length;
  // Worktrees an agent made next to the repository: any of them, imported or not, can move into ~/ava.
  const misplaced = visible.filter((s) => s.misplaced).length;
  const merged = sessions.filter((s) => s.state === 'merged').length;
  const missing = (data?.sessions ?? []).filter((s) => s.missing && s.id !== null).length;

  const all = delegations?.delegations ?? [];
  const nested = nest(sessions, all, data?.branch ?? null);
  const childrenOf = (branch: string | null) => all.filter((d) => branch !== null && d.leadBranch === branch);

  // Active first, the idle and merged folded, the user's or the agents' (lib/sessionList.ts).
  const everyRow: Row[] = [
    ...nested.rows,
    ...nested.underFolder.map((c) => ({ ...c, depth: 1 })),
    ...nested.orphans.flatMap((g) => g.children.map((c) => ({ ...c, depth: 1 }))),
  ];
  const tally = filterCounts(everyRow);
  // Shown once agents have sessions of their own; until then every session is the user's, as before. The rail has no
  // room for the chips: it shows every session rather than hide some with no word of why.
  const filtering = tally.agents > 0;
  const filter: SessionFilter = filtering && !railFolded ? filterChoice : 'all';
  const activeRow = (r: Row) => {
    const path = r.session.path;
    return (
      status(path) !== 'stopped' ||
      activity.folder(path) !== null ||
      (r.delegation !== null && isLive(r.delegation.status)) ||
      (subagents.get(path)?.running ?? 0) > 0
    );
  };
  const look = { active: activeRow, selected: current, now: Date.now() };
  const tiers = arrange(blocksOf(nested.rows), look, filter);
  const folderKids = arrange(
    nested.underFolder.map((c) => ({ rows: [{ ...c, depth: 1 }] })),
    look,
    filter,
  );
  const orphanGroups = arrange(
    nested.orphans.map((group) => ({ group, rows: group.children.map((c) => ({ ...c, depth: 1 })) })),
    look,
    filter,
  );
  const inactive = tiers.inactive.length + folderKids.inactive.length + orphanGroups.inactive.length;
  const shownTiers: Tier[] = ['active', 'recent'];

  const folderName = project.path?.split('/').pop() ?? project.name;
  // Where an agent draws in the project's main copy: its folder or the repository in focus, one of its clones.
  const folderRoots = [project.path, ...clonedServices(project).map((s) => s.folder)].filter(
    (p): p is string => typeof p === 'string',
  );
  // In a project of several repositories, each session says which one it is a worktree of.
  const repos = data?.repos ?? [];
  const repoOf = (session: Session): Repo | null => {
    if (repos.length < 2) return null;
    const repo = repos.find((r) => r.serviceId === (session.serviceId ?? null));
    if (!repo) return null;
    return { name: repo.name, service: project.services.find((s) => s.id === repo.serviceId) ?? null };
  };

  return (
    <SessionGrid
      title="Sessions"
      label="Where to work"
      layoutKey="ava.sessions.layout"
      count={sessions.length + 1}
      loading={!data}
      onNew={onNewSession}
      newLabel="New session"
      toolbar={
        filtering && (
          <div role="group" aria-label="Show the sessions started by" className="flex items-center gap-1 px-1.5 pb-1.5">
            {SESSION_FILTERS.map(({ id, label, title }) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => chooseFilter(id)}
                title={title}
                className={`inline-flex h-5 press items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors duration-[120ms] ${
                  filter === id
                    ? 'bg-selected text-foreground shadow-[inset_0_0_0_1px_var(--color-border-strong)]'
                    : 'text-faint hover:bg-hover hover:text-muted'
                }`}
              >
                {label}
                <span className="num font-normal text-faint">{tally[id]}</span>
              </button>
            ))}
          </div>
        )
      }
      after={
        <>
          {/* Worktrees AVA did not open: a quiet line, not a call to action. */}
          {outside > 0 && onImport && (
            <button
              type="button"
              onClick={onImport}
              className="group mx-0.5 mt-1.5 flex press items-center gap-2 rounded-control px-2 py-1.5 text-left text-[11px] text-faint hover:bg-hover hover:text-muted"
            >
              <FolderOpenIcon className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {outside === 1 ? 'A worktree' : `${outside} worktrees`} outside AVA
              </span>
              <span className="shrink-0 font-medium text-muted group-hover:text-foreground">Bring in</span>
            </button>
          )}
          {misplaced > 0 && onMove && (
            <button
              type="button"
              onClick={onMove}
              title="Worktrees outside ~/ava/sessions: agents made them next to the repository"
              className="group mx-0.5 mt-1.5 flex press items-center gap-2 rounded-control px-2 py-1.5 text-left text-[11px] text-faint hover:bg-hover hover:text-muted"
            >
              <FolderOpenIcon className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                Move {misplaced === 1 ? 'a worktree' : `${misplaced} worktrees`} into ~/ava
              </span>
            </button>
          )}
          {/* Sessions whose folder was deleted outside AVA: as quiet, to forget them. */}
          {missing > 0 && onForgetMissing && (
            <button
              type="button"
              onClick={onForgetMissing}
              className="group mx-0.5 mt-1.5 flex press items-center gap-2 rounded-control px-2 py-1.5 text-left text-[11px] text-faint hover:bg-hover hover:text-muted"
            >
              <FolderMinusIcon className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {missing === 1 ? 'A session’s folder is gone' : `${missing} sessions’ folders are gone`}
              </span>
              <span className="shrink-0 font-medium text-muted group-hover:text-foreground">Forget</span>
            </button>
          )}
          {data && sessions.length === 0 && (
            <p className="px-2 pt-2 text-xs leading-relaxed text-faint">
              A session is a branch in a folder of its own, where an agent works without touching the project&rsquo;s
              folder.
            </p>
          )}
        </>
      }
    >
      <Item
        selected={current === null}
        onSelect={() => onChoose(null)}
        kind={agents.get(project.path ?? '') ?? null}
        folder
        roots={folderRoots}
        name={folderName}
        branch={data?.branch ?? null}
        title={[folderName, data?.branch ?? 'Project folder'].join(' · ')}
        status={status(project.path)}
        activity={activity.folder(
          project.path,
          sessions.map((s) => s.path),
        )}
        menu={folderMenu}
      />
      {shownTiers
        .flatMap((t) => folderKids[t])
        .map(({ rows: [kid] }) => kid && sessionItem(kid.session, kid.delegation, 1))}
      {shownTiers.flatMap((t) => orphanGroups[t]).map(({ group }) => orphanGroup(group))}
      {shownTiers
        .flatMap((t) => tiers[t])
        .flatMap((b) => b.rows.map((r) => sessionItem(r.session, r.delegation, r.depth)))}
      {inactive > 0 && (
        <SessionFold
          label="Inactive"
          count={inactive}
          open={inactiveOpen}
          onToggle={toggleInactive}
          title={
            inactiveOpen
              ? 'Fold the inactive sessions'
              : 'Merged sessions, and the ones with no agent and no change for a day'
          }
        />
      )}
      {inactiveOpen && [
        ...folderKids.inactive.map(({ rows: [kid] }) => kid && sessionItem(kid.session, kid.delegation, 0)),
        ...orphanGroups.inactive.map(({ group }) => orphanGroup(group)),
        ...tiers.inactive.flatMap((b) => b.rows.map((r) => sessionItem(r.session, r.delegation, r.depth))),
      ]}
    </SessionGrid>
  );

  /** Children of a lead with no session here (Home's lead): its tile, then them unless folded. */
  function orphanGroup(group: Nested['orphans'][number]) {
    const live = group.children.filter((c) => isLive(c.delegation.status)).length;
    const open = !folded.includes(group.lead);
    const failed = group.children.filter((c) => c.delegation.status === 'failed').length;
    return [
      <SessionTile
        key={`lead:${group.lead}`}
        selected={false}
        onSelect={() => setFolded((f) => (open ? [...f, group.lead] : f.filter((x) => x !== group.lead)))}
        mark={(size) => (
          <AgentMark
            kind={group.children[0]?.delegation.leadAgent ?? null}
            state={live > 0 ? 'working' : 'idle'}
            size={size}
            title={`${group.leadName} · ${live} working`}
          />
        )}
        name={group.leadName}
        detail={[
          `${group.children.length} ${group.children.length === 1 ? 'child' : 'children'}`,
          failed ? `${failed} failed` : '',
        ]
          .filter(Boolean)
          .join(' · ')}
        said={live > 0 ? { word: `${live} working`, tone: 'text-accent-text' } : null}
        title={`${group.leadName}: the agents it delegated to${open ? '' : ' (folded)'}`}
        menu={() => [
          {
            label: open ? 'Fold its children' : 'Show its children',
            onSelect: () => setFolded((f) => (open ? [...f, group.lead] : f.filter((x) => x !== group.lead))),
          },
          ...(live > 0
            ? [
                'separator' as const,
                {
                  label: 'Stop its children…',
                  danger: true,
                  onSelect: () =>
                    void stopChildren(
                      group.children.map((c) => c.delegation),
                      group.leadName,
                    ),
                },
              ]
            : []),
        ]}
      />,
      ...(open ? group.children.map(({ session, delegation }) => sessionItem(session, delegation, 1)) : []),
    ];
  }

  function sessionItem(session: Session, delegation: Delegation | null, depth: number) {
    const state = sessionState(session, data?.defaultBranch ?? null);
    if (renaming === session.path) {
      return <RenameItem key={session.path} name={session.name} onDone={(name) => rename(session, name)} />;
    }
    const members = session.members ?? null;
    // A multi-repo session: one tile, its repositories listed inside it, each with its numbers and pull request.
    const repo: Repo | null = members
      ? { name: `${members.length} ${members.length === 1 ? 'repository' : 'repositories'}`, service: null }
      : repoOf(session);
    const repoOfMember = (m: Session) => project.services.find((s) => s.id === m.serviceId)?.repo?.path ?? null;
    const pull = members ? null : pullOfBranch(pulls, project.id, session.branch);
    const memberLines = members?.map((m) => ({
      session: m,
      service: project.services.find((s) => s.id === m.serviceId) ?? null,
      pull: pullOfBranch(pulls, project.id, m.branch, repoOfMember(m)),
      state: sessionState(m, data?.defaultBranch ?? null),
    }));
    const counts = [
      session.changes > 0 ? `${session.changes} changed` : '',
      session.ahead > 0 ? `↑${session.ahead}` : '',
      session.behind > 0 ? `↓${session.behind}` : '',
    ].filter(Boolean);
    return (
      <Item
        key={session.path}
        roots={[session.path]}
        selected={current === session.path}
        onSelect={() => onChoose(session.path)}
        kind={session.agent ?? agents.get(session.path) ?? null}
        bot={botOf(session.memberId)}
        origin={originOf(session, delegation)}
        name={session.name}
        branch={session.branch ?? 'detached'}
        branchState={state}
        repo={repo}
        pull={pull}
        title={[
          session.name,
          originOf(session, delegation) !== 'user' && ORIGIN_WORDS[originOf(session, delegation)],
          delegation &&
            `${childLabel(delegation)} for ${delegation.leadName}, ${DELEGATION_WORDS[delegation.status].word.toLowerCase()}`,
          repo?.name,
          session.branch ?? 'detached',
          state.title,
          ...counts,
          pull && pullTitle(pull),
          ...(session.links ?? []).map(linkLabel),
          ...(memberLines ?? []).map(
            ({ session: m, pull: p }) =>
              `${m.name}: ${[m.changes ? `${m.changes} changed` : '', m.ahead ? `↑${m.ahead}` : '', m.behind ? `↓${m.behind}` : '', p ? pullTitle(p) : ''].filter(Boolean).join(' ') || 'clean'}`,
          ),
          session.goal &&
            `Goal: ${session.goal.text} (${session.goal.status === 'met' ? 'met' : `turn ${session.goal.turns}`})`,
        ]
          .filter(Boolean)
          .join(' · ')}
        status={status(session.path)}
        activity={activity.folder(session.path)}
        subagents={subagents.get(session.path) ?? null}
        delegation={delegation}
        depth={depth}
        members={memberLines ?? null}
        links={session.links ?? []}
        menu={() => {
          const led = childrenOf(session.branch);
          return [
            ...continueMenu(session.path, session.taskId ?? null),
            { label: 'Open', onSelect: () => onChoose(session.path) },
            'separator' as const,
            ...(delegation ? delegationMenu(delegation) : []),
            ...(led.some((d) => isLive(d.status))
              ? [
                  {
                    label: 'Stop its children…',
                    danger: true,
                    onSelect: () => void stopChildren(led, session.name),
                  },
                  'separator' as const,
                ]
              : []),
            ...sessionMenu(session),
          ];
        }}
      />
    );
  }
}

/** The repository a session is on, in a project of several: its service's name and icon. */
type Repo = { name: string; service: Service | null };

/** A repository of a multi-repo session, as its tile lists it. */
type MemberLine = {
  session: Session;
  service: Service | null;
  pull: PullCi | null;
  state: ReturnType<typeof sessionState>;
};

/**
 * A multi-repo session's repositories under its list row: name, changes, ahead and behind, merge state and PR; then
 * its libraries linked into the members that use them (`linked: libs/core → api`).
 */
function MemberLines({ lines, links }: { lines: MemberLine[]; links: SessionLink[] }) {
  return (
    <ul aria-label="Its repositories" className="-mt-0.5 mb-1 ml-[38px] flex flex-col">
      {lines.map(({ session: m, service, pull, state }) => (
        <li
          key={m.path}
          title={[m.path, state.title].filter(Boolean).join(' · ')}
          className="flex h-5 min-w-0 items-center gap-1.5 text-[11px] text-faint"
        >
          {service && <RepoIcon service={service} />}
          <span className={`min-w-0 flex-1 truncate ${m.missing ? 'line-through' : ''}`}>{m.name}</span>
          {m.changes > 0 && <span className="num">{m.changes} changed</span>}
          {m.ahead > 0 && <span className="num">↑{m.ahead}</span>}
          {m.behind > 0 && <span className="num">↓{m.behind}</span>}
          {state.merged && <span className="text-success">Merged</span>}
          {pull && (
            <span className="num flex items-center gap-1">
              <CiDot pull={pull} />
              {pullLabel(pull)}
            </span>
          )}
        </li>
      ))}
      {links.map((link) => (
        <li
          key={`${link.library}>${link.consumer}>${link.package}`}
          title={linkTitle(link)}
          className={`flex h-5 min-w-0 items-center gap-1.5 text-[11px] ${linkWords(link).tone === 'warning' ? 'text-warning' : 'text-faint'}`}
        >
          <LinkSimpleHorizontalIcon className="mr-1 size-3 shrink-0 opacity-75" />
          <span className="min-w-0 flex-1 truncate">{linkLabel(link)}</span>
        </li>
      ))}
    </ul>
  );
}

function Item({
  roots,
  selected,
  onSelect,
  kind,
  bot = null,
  folder = false,
  name,
  branch,
  branchState,
  repo = null,
  pull = null,
  title,
  status,
  activity,
  menu,
  delegation = null,
  depth = 0,
  subagents = null,
  members = null,
  links = [],
  origin = 'user',
}: {
  /** Who started it: AVA for an agent gets a small mark. */
  origin?: SessionOrigin;
  /** A multi-repo session's repositories, listed under its row. */
  members?: MemberLine[] | null;
  /** A multi-repo session's libraries linked into the members that use them, listed under its repositories. */
  links?: SessionLink[];
  /**
   * The folders it stands for, where an agent's designs are drawn: a dot while one draws there. The project's folder
   * counts its repositories too, since an agent draws in the focused one.
   */
  roots: string[];
  /** The delegation whose child works in it: its state when no terminal of its agent is open. */
  delegation?: Delegation | null;
  /** How deep it nests under its lead. */
  depth?: number;
  /** The subagents its agent launched, and how many run. */
  subagents?: SubagentCount | null;
  /** The repository it is on, in a project of several. */
  repo?: Repo | null;
  /** The pull request of its branch, with its checks. */
  pull?: PullCi | null;
  status: Status;
  /** What its agents ask or need, on a corner of its mark. */
  activity: Activity | null;
  /** Its menu: on a right click, the context-menu key or Shift+F10. */
  menu: () => MenuItem[];
  selected: boolean;
  onSelect: () => void;
  /** The session's agent: its logo. */
  kind: AgentKind | null;
  /** The bot it runs as: its face, the agent in a badge. */
  bot?: Bot | null;
  /** The project's own folder: a folder unless an agent works there. */
  folder?: boolean;
  name: string;
  branch: string | null;
  /** What git says of the branch: merged, stale. */
  branchState?: ReturnType<typeof sessionState>;
  title: string;
}) {
  const drawing = useDesignActivity(roots);
  const look = useSessionLook();
  // Started by AVA for an agent: a small robot, in the corner of the mark in the grid, before the branch in the list.
  const agentMade = origin !== 'user' ? ORIGIN_WORDS[origin] : null;
  const ring = selected ? 'var(--ava-selected)' : 'var(--ava-glass-ring)';
  // A question or a call for attention takes the mark's corner: its badge says it, not the state's dot.
  const call = activity?.kind === 'asking' || activity?.kind === 'attention' ? activity.label : null;
  const called = call !== null;
  // A child with no terminal open (a headless run) shows its delegation's state.
  const delegated = delegation && status === 'stopped' ? delegation.status : null;
  const shown = call ?? (delegated ? DELEGATION_WORDS[delegated].word : STATUS_LABELS[status]);
  const markState: AgentState = delegated ? DELEGATION_STATES[delegated] : STATUS_STATES[status];
  const mark = (size: number) => (
    <span className="relative inline-grid shrink-0">
      {folder && status === 'stopped' ? (
        <span
          className="grid shrink-0 place-items-center rounded-[30%] bg-hover text-muted"
          style={{ width: size, height: size }}
        >
          <FolderIcon className={size < 26 ? 'size-3.5' : 'size-4'} />
        </span>
      ) : (
        <AgentMark
          kind={kind}
          bot={bot}
          state={called ? 'idle' : markState}
          size={size}
          pulse={!called && status === 'news'}
          ring={ring}
          title={`${title} · ${shown}`}
        />
      )}
      {drawing && (
        <span
          aria-hidden
          className="absolute -top-0.5 -left-0.5 size-2 animate-pulse rounded-full"
          style={{ background: authorColor(drawing.author), boxShadow: `0 0 0 1.5px ${ring}` }}
        />
      )}
      {agentMade && look !== 'list' && (
        <RobotIcon
          aria-hidden
          className="pointer-events-none absolute -top-0.5 -right-0.5 size-3 rounded-full bg-glass-ring p-px text-faint"
        />
      )}
      <ActivityBadge
        activity={activity}
        showCount={false}
        size={size < 26 ? 14 : 16}
        ring={ring}
        className="absolute -right-1.5 -bottom-1.5"
      />
    </span>
  );
  // The list row says the agent's state first; with no agent, what git says of the branch.
  let said: { word: string; tone: string } | null = null;
  if (activity?.kind === 'asking') said = { word: 'Asks you', tone: 'text-danger' };
  else if (activity?.limit) said = { word: activity.resumes ?? 'Limit hit', tone: 'text-warning' };
  else if (activity?.kind === 'attention') said = STATUS_WORDS.news;
  else if (drawing) said = { word: `${drawing.author} is drawing`, tone: 'text-accent-text' };
  else if (status !== 'stopped') said = STATUS_WORDS[status];
  else if (delegated) said = DELEGATION_WORDS[delegated];
  else if (pull?.pullState === 'open' && pull.state === 'failing') said = { word: 'CI failing', tone: 'text-danger' };
  else if (branchState?.merged) said = { word: 'Merged', tone: 'text-success' };
  else if (branchState?.title) said = { word: 'Stale', tone: 'text-faint' };
  const subagentWords = subagents
    ? `${subagents.total} subagent${subagents.total === 1 ? '' : 's'}${subagents.running ? `, ${subagents.running} running` : ''}`
    : null;
  return (
    <SessionTile
      selected={selected}
      onSelect={onSelect}
      mark={mark}
      name={name}
      extra={
        subagents && (
          <span
            title={subagentWords ?? undefined}
            aria-label={subagentWords ?? undefined}
            className={`num flex shrink-0 items-center gap-0.5 text-[11px] ${subagents.running ? 'text-accent-text' : 'text-faint'}`}
          >
            <FlowArrowIcon className="size-3" />
            {subagents.running || subagents.total}
          </span>
        )
      }
      detail={
        <>
          {agentMade && (
            <span title={agentMade} aria-label={agentMade} className="mr-1 inline-block align-[-2px]">
              <RobotIcon className="size-3" />
            </span>
          )}
          {repo && (
            <>
              {repo.service && <RepoIcon service={repo.service} />}
              {repo.name} ·{' '}
            </>
          )}
          {pull && pull.pullState === 'open' && pull.state !== 'none' && (
            <>
              <CiDot pull={pull} className="mr-1 align-[1px]" />
              {pullLabel(pull)} ·{' '}
            </>
          )}
          <span className={`font-mono ${branchState?.branchTone ?? ''}`}>{branch ?? 'Project folder'}</span>
        </>
      }
      said={said}
      title={call ? `${title} · ${call}` : title}
      menu={menu}
      depth={depth}
      below={members && members.length > 0 ? <MemberLines lines={members} links={links} /> : null}
    />
  );
}

/** A repository's icon in a line of text, small and quiet. */
function RepoIcon({ service }: { service: Service }) {
  return (
    <span className="mr-1 inline-block align-[-2px] opacity-75">
      <ServiceIconView service={service} className="size-3" />
    </span>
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
    <form onSubmit={submit} className="col-span-full justify-self-stretch px-1 py-1">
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
