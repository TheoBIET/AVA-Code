import { openUrl } from '@tauri-apps/plugin-opener';
import {
  Brain,
  CalendarClock,
  ChevronRight,
  Gauge,
  GitPullRequest,
  LayoutGrid,
  type LucideIcon,
  MessagesSquare,
  Plus,
  ScrollText,
  SlidersHorizontal,
  Users,
  Workflow,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { END_EVENTS, WAIT_EVENTS, type Doing, doingOf, lastEventIn } from '@/lib/agentDoing';
import { AGENT_NAMES, type AgentEvent, type AgentProcess, type Bot, type Project, type Session, api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { commandShortcut, useCommand } from '@/lib/commands';
import { baseName } from '@/lib/format';
import { useSessionStates } from '@/lib/sessionActivity';
import { dayBefore, hoursLabel } from '@/lib/stats';
import { isStarted, keyOf, shownServices } from '@/lib/tasks';
import { localDay } from '@/lib/timeTracking';
import { botOf, useBots } from '@/lib/workforce';

import { AGENT_STATE_NAMES, AgentMark, type AgentState } from './AgentMark';
import {
  HermesAutomations,
  HermesChat,
  HermesDashboard,
  HermesLogs,
  HermesStarting,
  useHermesState,
} from './HermesTabs';
import { HermesConfiguration } from './HermesView';
import { HomeActivity, HomeStatStrip } from './HomeStats';
import { PLATE, PLATE_ROWS, ROW, SectionHead } from './Plates';
import { ProjectLogo } from './ProjectLogo';
import type { ProjectTab } from './ProjectView';
import { SidebarNav } from './Sidebar';
import { SidebarSlot } from './SidebarSlot';
import { SkeletonList } from './Skeleton';
import { useInterval } from './statusbar/Segment';
import { WorkforceView } from './team/WorkforceView';
import { TitleBarSlot } from './TitleBar';
import { Button } from './ui';
import { VaultView } from './VaultView';

/**
 * AVA's home: what is happening across every project. Your day in one strip, the agents at work and the one waiting
 * for you, what needs you, the projects, then where the time went.
 */
type HomeProps = {
  /** The project open before the home: its notes come first in the memory. */
  currentProject?: string;
  /** The user's name, for the greeting. */
  user?: string | null;
  projects: Project[];
  loadingIcons: ReadonlySet<string>;
  onOpen: (projectId: string, tab: ProjectTab) => void;
  onCreate: () => void;
};

type HomeTab = 'overview' | 'team' | 'chat' | 'dashboard' | 'automations' | 'logs' | 'memory' | 'configuration';
type HomeTabOption = { id: HomeTab; label: string; icon: LucideIcon; disabled?: boolean };
const HOME_TABS: HomeTabOption[] = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'team', label: 'Team', icon: Users },
  { id: 'chat', label: 'Chat', icon: MessagesSquare },
  { id: 'dashboard', label: 'Dashboard', icon: Gauge },
  { id: 'automations', label: 'Automations', icon: Workflow },
  { id: 'logs', label: 'Logs', icon: ScrollText },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'configuration', label: 'Configuration', icon: SlidersHorizontal },
];
/** Tabs saved before Hermes's tabs were split. */
const RENAMED: Record<string, HomeTab> = { conversations: 'chat', hermes: 'configuration' };
const HOME_TAB_KEY = 'ava.home.tab';
/** The tabs that show a running Hermes: hidden without one, closed while it starts. */
const HERMES_TABS = new Set<HomeTab>(['chat', 'dashboard', 'automations', 'logs']);

/**
 * The home's tabs: what happens across the projects, then Hermes, the agent that orchestrates them: its conversations,
 * the memory vault it owns and every agent shares, and its configuration.
 */
export function HomeView(props: HomeProps) {
  const [tab, setTab] = useState<HomeTab>(() => {
    const saved = localStorage.getItem(HOME_TAB_KEY) ?? '';
    return HOME_TABS.find((t) => t.id === (RENAMED[saved] ?? saved))?.id ?? 'overview';
  });
  const choose = (next: HomeTab) => {
    localStorage.setItem(HOME_TAB_KEY, next);
    setTab(next);
  };
  const hermes = useHermesState();
  const options = HOME_TABS.filter((t) => hermes.present || !HERMES_TABS.has(t.id)).map((t) =>
    HERMES_TABS.has(t.id) && hermes.state !== 'ready' ? { ...t, disabled: true } : t,
  );
  // A Hermes tab saved while Hermes was there, now gone: the overview.
  const shown = hermes.present === false && HERMES_TABS.has(tab) ? 'overview' : tab;
  const waiting = HERMES_TABS.has(shown) && hermes.state !== 'ready';
  const newProject = commandShortcut('newProject');
  // ⌘⇧] and ⌘⇧[ go through Home's views as through a project's.
  useCommand(['nextView', 'previousView'], (id) => {
    const open = options.filter((o) => !o.disabled);
    const at = open.findIndex((o) => o.id === shown);
    const next = open[(at + (id === 'nextView' ? 1 : -1) + open.length) % open.length];
    if (next) choose(next.id);
  });
  return (
    <>
      {/* Home's views are listed in the sidebar, as a project's are. */}
      <SidebarSlot place="views">
        <SidebarNav
          entries={options.map((o) => ({
            id: o.id,
            label: o.label,
            icon: o.icon,
            current: o.id === shown,
            disabled: o.disabled,
            onClick: () => choose(o.id),
          }))}
        />
      </SidebarSlot>
      <TitleBarSlot>
        <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 pl-1 font-medium text-muted">
          <span className="shrink-0 font-semibold text-foreground">Home</span>
          <ChevronRight aria-hidden className="size-3 shrink-0 text-faint" />
          <span className="truncate">{options.find((o) => o.id === shown)?.label}</span>
        </nav>
        <Button
          className="ml-auto"
          title={newProject ? `New project (${newProject})` : 'New project'}
          onClick={props.onCreate}
        >
          <Plus /> New project
        </Button>
      </TitleBarSlot>
      {shown === 'overview' && <HomeOverview {...props} />}
      {shown === 'team' && <WorkforceView projects={props.projects} onOpen={props.onOpen} />}
      {waiting && <HermesStarting state={hermes.state} onStarted={hermes.reload} />}
      {!waiting && shown === 'chat' && <HermesChat />}
      {!waiting && shown === 'dashboard' && <HermesDashboard />}
      {!waiting && shown === 'automations' && <HermesAutomations />}
      {!waiting && shown === 'logs' && <HermesLogs />}
      {shown === 'memory' && <VaultView project={props.currentProject} />}
      {shown === 'configuration' && <HermesConfiguration />}
    </>
  );
}

/** An agent running on this Mac, where it works and what it does. */
type AtWork = {
  agent: AgentProcess;
  project: Project | null;
  session: Session | null;
  /** The bot the session's member runs as. */
  bot: Bot | null;
  /** Its folder's name, when it works outside a session: the project's own folder. */
  folder: string | null;
  /** The branch it works on: its session's, or the project folder's. */
  branch: string | null;
  state: AgentState;
  doing: Doing | null;
  /** Since when it waits for you, in milliseconds. */
  waitingSince: number | null;
};

/** Something only you can move: an agent's question, a review, a task past its date. */
type Need = {
  key: string;
  project: Project;
  lead: ReactNode;
  title: ReactNode;
  meta: ReactNode;
  action: string;
  run: () => void;
};

function HomeOverview({ user, projects, loadingIcons, onOpen, onCreate }: HomeProps) {
  const [running, setRunning] = useState<AgentProcess[] | null>(() => peek('home.agents'));
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [sessions, setSessions] = useState<Record<string, Session[]>>(() =>
    Object.fromEntries(projects.map((p) => [p.id, peek<{ sessions: Session[] }>(`sessions:${p.id}`)?.sessions ?? []])),
  );
  // Each project folder's own branch, for an agent at work there rather than in a session.
  const [branches, setBranches] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(
      projects.map((p) => [p.id, peek<{ branch: string | null }>(`sessions:${p.id}`)?.branch ?? null]),
    ),
  );
  const [showAll, setShowAll] = useState(false);
  const { bots } = useBots();
  const withFolder = projects
    .filter((p) => p.path)
    .map((p) => p.id)
    .join(' ');
  const load = useCallback(() => {
    api.resources().then(
      (r) => setRunning(keep('home.agents', r.agents)),
      () => setRunning([]),
    );
    api.agentEvents(null, null, 300).then(
      (list) => setEvents([...list].sort((a, b) => b.at - a.at)),
      () => {},
    );
  }, []);
  const loadSessions = useCallback(() => {
    for (const id of withFolder.split(' ').filter(Boolean)) {
      api.projectSessions(id).then(
        (data) => {
          setSessions((all) => ({ ...all, [id]: keep(`sessions:${id}`, data).sessions }));
          setBranches((all) => ({ ...all, [id]: data.branch }));
        },
        () => {},
      );
    }
  }, [withFolder]);
  useEffect(() => {
    load();
    loadSessions();
    const both = () => {
      load();
      loadSessions();
    };
    window.addEventListener('focus', both);
    return () => window.removeEventListener('focus', both);
  }, [load, loadSessions]);
  useInterval(load, 15_000);
  useInterval(loadSessions, 30_000);
  const terminals = useSessionStates();

  const atWork = useMemo(
    () =>
      atWorkOf(
        (running ?? []).map((agent) => describe(agent, projects, sessions, branches, bots ?? [], events, terminals)),
      ),
    [running, projects, sessions, branches, bots, events, terminals],
  );

  if (projects.length === 0) {
    return (
      <div className="grid flex-1 place-items-center">
        <div className="flex max-w-xs flex-col items-center gap-3 text-center">
          <h1 className="text-title font-semibold">No projects yet</h1>
          <p className="text-muted">A project gathers the services it is made of and the repositories behind them.</p>
          <Button variant="primary" onClick={onCreate}>
            <Plus /> New project
          </Button>
        </div>
      </div>
    );
  }

  const inProgress = projects.reduce(
    (sum, p) => sum + p.tasks.filter((t) => isStarted(t.status) && !t.archived).length,
    0,
  );
  const needs = needsOf(projects, atWork, onOpen);
  const shownAgents = showAll ? atWork : atWork.slice(0, AT_WORK_SHOWN);
  const hidden = atWork.length - shownAgents.length;
  let agents: ReactNode = (
    <div className={`${PLATE} grid grid-cols-[repeat(auto-fill,minmax(max(220px,24.9%),1fr))] overflow-hidden`}>
      {shownAgents.map((work) => (
        <AgentTile
          key={work.agent.pid}
          work={work}
          onOpen={work.project ? () => onOpen(work.project?.id ?? '', 'code') : undefined}
        />
      ))}
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="flex min-h-[76px] items-center justify-center p-4 text-muted shadow-[-1px_0_0_var(--color-border),0_-1px_0_var(--color-border)] transition-colors duration-[120ms] hover:bg-hover hover:text-foreground"
        >
          and {hidden} more
        </button>
      )}
    </div>
  );
  if (running === null) agents = <SkeletonList rows={2} label="Looking for running agents" />;
  else if (atWork.length === 0) {
    agents = (
      <p className={`${PLATE} px-4 py-3.5 text-muted`}>
        No agent is running. Start one from a project’s sessions: each works on a branch of its own.
      </p>
    );
  }
  const first = user?.trim().split(/\s+/)[0];

  return (
    <div className="@container min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-7 pt-4 pr-8 pb-12 pl-6">
        <header className="flex flex-col gap-1.5">
          <h1 className="text-display font-semibold text-balance">
            {greeting()}
            {first ? `, ${first}` : ''}
          </h1>
          <p className="text-read text-muted">{summary(atWork, inProgress, projects.length)}</p>
        </header>

        <HomeStatStrip projects={projects} />

        <section>
          <SectionHead title="Agents at work" count={running === null ? undefined : atWork.length} />
          {agents}
        </section>

        <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <section className="min-w-0">
            <SectionHead title="Needs you" count={needs.length} />
            {needs.length === 0 ? (
              <p className={`${PLATE} px-4 py-3.5 text-muted`}>
                Nothing waits for you: no agent asks, no review, nothing late.
              </p>
            ) : (
              <div className={PLATE_ROWS}>
                {needs.map((need) => (
                  <div key={need.key} className={`${ROW} hover:bg-hover`}>
                    <span className="grid size-[30px] shrink-0 place-items-center text-muted">{need.lead}</span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{need.title}</span>
                      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                        <ProjectLogo project={need.project} className="size-3.5 text-[8px]" />
                        <span className="min-w-0 truncate">{need.meta}</span>
                      </span>
                    </div>
                    <Button className="h-6 px-2 text-xs" onClick={need.run}>
                      {need.action}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="min-w-0">
            <SectionHead title="Projects" count={projects.length} />
            <div className={PLATE_ROWS}>
              {projects.map((project) => (
                <ProjectRow
                  key={project.id}
                  project={project}
                  loading={loadingIcons.has(project.id)}
                  crew={atWork.filter((w) => w.project?.id === project.id)}
                  onOpen={() => onOpen(project.id, 'overview')}
                />
              ))}
            </div>
          </section>
        </div>

        <HomeActivity projects={projects} onOpen={(id) => onOpen(id, 'overview')} />
      </div>
    </div>
  );
}

const STATE_NAMES: Record<AgentState, string> = { ...AGENT_STATE_NAMES, done: 'done with its turn' };

/** The agents at work shown at first; the others behind "and N more". */
const AT_WORK_SHOWN = 8;

/** An agent at work: its mark, its session and how long it has run, where, and what it does now. */
function AgentTile({ work, onOpen }: { work: AtWork; onOpen?: () => void }) {
  const { agent, project, session, bot, folder, branch, state, doing } = work;
  const name = session?.name ?? folder ?? project?.name ?? AGENT_NAMES[agent.kind];
  const where = project ? project.name : 'Outside a project';
  const who = bot ? `${bot.name}, on ${AGENT_NAMES[agent.kind]}` : AGENT_NAMES[agent.kind];
  return (
    <button
      type="button"
      disabled={!onOpen}
      onClick={onOpen}
      title={agent.cwd ?? undefined}
      className="flex min-w-0 gap-3 p-4 text-left shadow-[-1px_0_0_var(--color-border),0_-1px_0_var(--color-border)] transition-colors duration-[120ms] enabled:hover:bg-hover"
    >
      <AgentMark kind={agent.kind} bot={bot} state={state} size={40} title={`${who}, ${STATE_NAMES[state]}`} />
      <span className="flex min-w-0 flex-col gap-[3px]">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-semibold">{name}</span>
          <span className="num shrink-0 text-xs text-faint">{hoursLabel(agent.elapsed)}</span>
        </span>
        <span className="flex min-w-0 items-center gap-[5px] text-xs whitespace-nowrap text-muted">
          {project && <ProjectLogo project={project} className="size-3.5 text-[8px]" />}
          <span className="truncate">
            {where}
            {branch && (
              <>
                {' · '}
                <span className="font-mono text-[11.5px]">{branch}</span>
              </>
            )}
          </span>
        </span>
        <span className={`truncate text-xs ${state === 'waiting' ? 'text-warning' : 'text-foreground'}`}>
          {state === 'waiting' ? (doing?.object ?? 'Waits for you') : <DoingLine doing={doing} state={state} />}
        </span>
      </span>
    </button>
  );
}

function DoingLine({ doing, state }: { doing: Doing | null; state: AgentState }) {
  if (!doing) return <span className="text-muted">{state === 'working' ? 'Working' : 'Between two turns'}</span>;
  return (
    <>
      {doing.verb}
      {doing.object && (
        <> {doing.code ? <span className="font-mono text-[11.5px]">{doing.object}</span> : doing.object}</>
      )}
    </>
  );
}

/** A project in a row: its open work, this week's time and the agents in it. */
function ProjectRow({
  project,
  loading,
  crew,
  onOpen,
}: {
  project: Project;
  loading: boolean;
  crew: AtWork[];
  onOpen: () => void;
}) {
  const open = project.tasks.filter((t) => t.status !== 'done' && t.parentId === null && !t.archived).length;
  const started = project.tasks.filter((t) => isStarted(t.status) && !t.archived).length;
  const services = shownServices(project.services).length;
  const week = Array.from({ length: 7 }, (_, i) => project.time?.[dayBefore(i)] ?? 0).reduce((a, b) => a + b, 0);
  const shown = crew.slice(0, 3);
  return (
    <button type="button" onClick={onOpen} className={`${ROW} hover:bg-hover`}>
      <ProjectLogo project={project} loading={loading} className="size-7 bg-active text-xs" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{project.name}</span>
        <span className="truncate text-xs text-muted">
          {[plural(open, 'open task'), started > 0 ? `${started} in progress` : '', plural(services, 'service')]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      {week > 0 && (
        <span className="num shrink-0 text-xs text-faint" title="This week">
          {hoursLabel(week)}
        </span>
      )}
      <span className="flex min-w-12 shrink-0 justify-end gap-1">
        {shown.map((w) => (
          <AgentMark
            key={w.agent.pid}
            kind={w.agent.kind}
            bot={w.bot}
            state={w.state}
            size={20}
            title={`${w.session?.name ?? w.bot?.name ?? AGENT_NAMES[w.agent.kind]}, ${STATE_NAMES[w.state]}`}
          />
        ))}
        {crew.length > shown.length && (
          <span className="num self-center text-[11px] text-faint">+{crew.length - shown.length}</span>
        )}
      </span>
    </button>
  );
}

const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/**
 * Where an agent works (its project, its session) and what it does: its newest event says it, or its terminal (news
 * waiting for you, output flowing), or its processor.
 */
function describe(
  agent: AgentProcess,
  projects: Project[],
  sessions: Record<string, Session[]>,
  branches: Record<string, string | null>,
  bots: Bot[],
  events: AgentEvent[],
  terminals: ReadonlyMap<string, { working: boolean; news: boolean }>,
): AtWork {
  const cwd = agent.cwd ?? '';
  let project: Project | null = null;
  let session: Session | null = null;
  for (const candidate of projects) {
    const found = (sessions[candidate.id] ?? []).find((s) => inside(cwd, s.path));
    if (found) {
      project = candidate;
      session = found;
      break;
    }
    if (candidate.path && inside(cwd, candidate.path)) project = candidate;
    // A session AVA has not listed yet: `~/ava/sessions/<folder>/<name>`.
    const match = /\/ava\/sessions\/([^/]+)\//.exec(`${cwd}/`);
    if (!project && match && candidate.path && match[1] === baseName(candidate.path)) project = candidate;
    if (project) break;
  }
  const folder = project && !session ? baseName(agent.folder ?? project.path ?? cwd) : null;
  let branch = session?.branch ?? null;
  if (project && !session) branch = branches[project.id] ?? null;
  const member = project && session?.memberId ? project.team?.members.find((m) => m.id === session.memberId) : null;
  const bot = project && member ? botOf(project, bots, member) : null;
  const home = session?.path ?? cwd;
  // A question stays open until the agent moves on, however long you take.
  const newest = cwd ? events.find((e) => e.cwd !== null && inside(e.cwd, home)) : undefined;
  const recent = cwd ? lastEventIn(events, home) : null;
  const terminal = terminals.get(home);
  let state: AgentState = 'idle';
  let doing: Doing | null = null;
  let waitingSince: number | null = null;
  if (newest && WAIT_EVENTS.includes(newest.kind)) {
    state = 'waiting';
    doing = { verb: '', object: newest.detail, code: false };
    waitingSince = newest.at;
  } else if (terminal?.news) {
    state = 'waiting';
    doing = { verb: '', object: 'Done, with news for you', code: false };
  } else if (recent && !END_EVENTS.includes(recent.kind)) {
    state = 'working';
    doing = doingOf(recent);
  } else if (terminal?.working || agent.load.cpu >= 5) {
    state = 'working';
  } else if (recent) {
    state = 'done';
  }
  return { agent, project, session, bot, folder, branch, state, doing, waitingSince };
}

const URGENCY: Record<AgentState, number> = { waiting: 0, working: 1, done: 2, idle: 3 };

/**
 * The agents worth a tile: those in a project (an agent at the root of the Mac or in a folder AVA does not know is a
 * helper, such as an editor's completion process), one per session and provider (a second process of the same agent
 * in the same folder adds nothing), the ones waiting for you first, then the working ones, the longest-running first.
 */
function atWorkOf(all: AtWork[]): AtWork[] {
  const kept = new Map<string, AtWork>();
  for (const work of all) {
    if (!work.project) continue;
    const key = `${work.agent.kind}|${work.session?.path ?? work.project.path ?? work.project.id}`;
    const before = kept.get(key);
    if (!before || URGENCY[work.state] < URGENCY[before.state]) kept.set(key, work);
  }
  return [...kept.values()].sort((a, b) => URGENCY[a.state] - URGENCY[b.state] || b.agent.elapsed - a.agent.elapsed);
}

/** What waits on you, the agents first, then the reviews, then what is late. */
function needsOf(projects: Project[], atWork: AtWork[], onOpen: (projectId: string, tab: ProjectTab) => void): Need[] {
  const needs: Need[] = [];
  for (const work of atWork) {
    const { project } = work;
    if (work.state !== 'waiting' || !project) continue;
    const since = work.waitingSince ?? null;
    needs.push({
      key: `agent:${work.agent.pid}`,
      project,
      lead: <AgentMark kind={work.agent.kind} bot={work.bot} state="waiting" size={30} />,
      title: work.doing?.object ?? `${work.bot?.name ?? AGENT_NAMES[work.agent.kind]} waits for you`,
      meta: [project.name, work.session?.name, since ? `waiting ${hoursLabel((Date.now() - since) / 1000)}` : 'waiting']
        .filter(Boolean)
        .join(' · '),
      action: 'Open',
      run: () => onOpen(project.id, 'code'),
    });
  }
  for (const project of projects) {
    for (const task of project.tasks) {
      if (task.archived || task.status !== 'inReview') continue;
      const pr = task.pullRequest ? /\/pull\/(\d+)/.exec(task.pullRequest)?.[1] : undefined;
      needs.push({
        key: `review:${task.id}`,
        project,
        lead: <GitPullRequest className="size-4" />,
        title: `Review ${pr ? `#${pr} · ` : ''}${task.title}`,
        meta: [project.name, keyOf(project, task), 'in review'].filter(Boolean).join(' · '),
        action: 'Review',
        run: () => (task.pullRequest ? void openUrl(task.pullRequest) : onOpen(project.id, 'tasks')),
      });
    }
  }
  const today = localDay();
  for (const project of projects) {
    for (const task of project.tasks) {
      if (task.archived || task.status === 'done' || !task.due || task.due >= today) continue;
      needs.push({
        key: `late:${task.id}`,
        project,
        lead: <CalendarClock className="size-4 text-danger" />,
        title: task.title,
        meta: (
          <>
            {project.name} · <span className="text-danger">{lateLabel(task.due, today)}</span>
          </>
        ),
        action: 'Open',
        run: () => onOpen(project.id, 'tasks'),
      });
    }
  }
  return needs.slice(0, 8);
}

function lateLabel(due: string, today: string): string {
  const days = Math.round((Date.parse(`${today}T12:00:00`) - Date.parse(`${due}T12:00:00`)) / 86_400_000);
  if (days <= 1) return 'due yesterday';
  return `due ${days} days ago`;
}

function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 5) return 'Working late';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five'];

function summary(atWork: AtWork[], tasks: number, projects: number): string {
  const waiting = atWork.filter((w) => w.state === 'waiting').length;
  const agents = atWork.length > 0 ? `${plural(atWork.length, 'agent')} at work` : 'No agent running';
  const asks = waiting > 0 ? `, ${WORDS[waiting] ?? waiting} waiting for you` : '';
  return `${agents}${asks}. ${plural(tasks, 'task')} in progress across ${plural(projects, 'project')}.`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}
