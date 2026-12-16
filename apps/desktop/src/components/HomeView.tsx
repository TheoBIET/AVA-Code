import {
  BrainIcon,
  CalendarDotsIcon,
  CaretRightIcon,
  ChatsIcon,
  FlowArrowIcon,
  GitPullRequestIcon,
  PlusIcon,
  SquaresFourIcon,
  TrayIcon,
  UsersIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { END_EVENTS, WAIT_EVENTS, type Doing, doingOf, lastEventIn } from '@/lib/agentDoing';
import {
  AGENT_NAMES,
  type AgentEvent,
  type AgentProcess,
  type Bot,
  type Project,
  type Session,
  type UsageReport,
  api,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { commandShortcut, useCommand, VIEW_SLOTS } from '@/lib/commands';
import { baseName } from '@/lib/format';
import type { IconComponent } from '@/lib/icons';
import { useInboxCount } from '@/lib/inbox';
import { useInterval } from '@/lib/interval';
import { refOfUrl } from '@/lib/pulls';
import { useSessionStates } from '@/lib/sessionActivity';
import { hoursLabel } from '@/lib/stats';
import { keyOf, isDone, reviewColumn } from '@/lib/tasks';
import { localDay } from '@/lib/timeTracking';
import type { ProjectActions } from '@/lib/useProjects';
import {
  addonsShown,
  arrangeWithAddons,
  landingView,
  layoutOf,
  stepIndex,
  useHomeAddons,
  useHomeLayout,
} from '@/lib/viewLayout';
import { botOf, useBots } from '@/lib/workforce';

import { AGENT_STATE_NAMES, AgentMark, type AgentState } from './AgentMark';
import { AutomationsView } from './AutomationsView';
import { HomeDashboard } from './home/HomeDashboard';
import { HomeContext, type HomeData } from './home/homeData';
import { HomeChat } from './HomeChat';
import { InboxView } from './InboxView';
import { ProjectLogo } from './ProjectLogo';
import type { ProjectTab } from './ProjectView';
import { SidebarNav } from './Sidebar';
import { SidebarSlot } from './SidebarSlot';
import { WorkforceView } from './team/WorkforceView';
import { TitleBarSlot } from './TitleBar';
import { Button } from './ui';
import { VaultView } from './VaultView';
import type { Arrange } from './ViewsArrange';

/**
 * AVA's home: what is happening across every project, as a dashboard of widgets the user arranges (the same widgets as
 * their page): the day against its goal, the agents at work and what waits for you, the projects, where the time went.
 */
type HomeProps = {
  /** The project open before the home: its notes come first in the memory. */
  currentProject?: string;
  /** The user's name, for the greeting. */
  user?: string | null;
  projects: Project[];
  loadingIcons: ReadonlySet<string>;
  /** The projects' changes, for the inbox's actions (moving a task on, commenting, opening a session). */
  actions: ProjectActions;
  onOpen: (projectId: string, tab: ProjectTab) => void;
  onCreate: () => void;
  /** Settings › GitHub & GitLab, where the account blocks send you without an account. */
  onOpenAccounts: () => void;
};

type HomeTab = 'overview' | 'inbox' | 'team' | 'automations' | 'chat' | 'memory';
type HomeTabOption = { id: HomeTab; label: string; icon: IconComponent; disabled?: boolean };
const HOME_TABS: HomeTabOption[] = [
  { id: 'overview', label: 'Overview', icon: SquaresFourIcon },
  { id: 'inbox', label: 'Inbox', icon: TrayIcon },
  { id: 'team', label: 'Team', icon: UsersIcon },
  { id: 'automations', label: 'Automations', icon: FlowArrowIcon },
  { id: 'chat', label: 'Chat', icon: ChatsIcon },
  { id: 'memory', label: 'Memory', icon: BrainIcon },
];
/** Home's add-ons, added from the views' gallery, and what each is for; Overview, Inbox and Chat are its core views. */
const HOME_ADDONS: Partial<Record<HomeTab, string>> = {
  team: "Every project's agents: who works on what, and their bots.",
  automations: 'Runs started on a schedule or by a board event, across the projects.',
  memory: "The agents' shared vault: every project's notes.",
};
const HOME_ADDON_IDS = new Set(HOME_TABS.map((t) => t.id).filter((id) => HOME_ADDONS[id] !== undefined));
/**
 * Tabs saved under older names: Hermes's, before it was removed (2026-12-12). Its dashboard is the overview, its jobs
 * and logs the automations and their runs; its configuration went to Settings, so the overview.
 */
const RENAMED: Record<string, HomeTab> = {
  conversations: 'chat',
  hermes: 'overview',
  dashboard: 'overview',
  hermesJobs: 'automations',
  logs: 'automations',
  configuration: 'overview',
};
/** Home's open view, on this Mac: the inbox command (⇧⌘I) sets it before Home shows. */
export const HOME_TAB_KEY = 'ava.home.tab';

/**
 * The home's tabs: what happens across the projects, the chat with the lead (the user's own agent, across every
 * project), and the memory vault every agent shares.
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
  // The views as their user arranged them: the order and what the sidebar lists, kept on this Mac.
  const [layout, setLayout] = useHomeLayout();
  // Its add-ons; until the user first adds or removes one, the ones it lists (all of them unless hidden).
  const [savedAddons, setAddons] = useHomeAddons();
  const available = HOME_TABS;
  const all = available.map((t) => t.id);
  const added = savedAddons
    ? HOME_TABS.map((t) => t.id).filter((id) => HOME_ADDON_IDS.has(id) && savedAddons.includes(id))
    : addonsShown(all, layout, new Set<HomeTab>(), HOME_ADDON_IDS, 'overview');
  const slots = arrangeWithAddons(all, layout, HOME_ADDON_IDS, new Set(added), 'overview');
  const items = slots.flatMap((slot) => {
    const tab = available.find((t) => t.id === slot.id);
    return tab ? [{ ...slot, label: tab.label, icon: tab.icon, addon: HOME_ADDON_IDS.has(slot.id) }] : [];
  });
  const keepAddons = () => !savedAddons && setAddons(added);
  const options = items.filter((i) => i.shown).flatMap((i) => available.filter((t) => t.id === i.id));
  const arrange: Arrange = {
    items,
    locked: 'overview',
    custom: layout !== null,
    onChange: (next) => {
      keepAddons();
      setLayout(layoutOf(next));
    },
    onReset: () => {
      keepAddons();
      setLayout(null);
    },
    addons: {
      catalog: available.flatMap((tab) => {
        const description = HOME_ADDONS[tab.id];
        return description ? [{ ...tab, description, added: added.includes(tab.id) }] : [];
      }),
      onAdd: (id) => {
        const tab = available.find((t) => t.id === id);
        if (!tab) return;
        setAddons([...added.filter((a) => a !== tab.id), tab.id]);
        choose(tab.id);
      },
      onRemove: (id) => {
        setAddons(added.filter((a) => a !== id));
        if (tab === id) choose('overview');
      },
    },
  };
  // A view saved as open but removed since shows the overview.
  const shown = landingView(savedAddons, HOME_ADDON_IDS, tab, 'overview');
  const newProject = commandShortcut('newProject');
  const waiting = useInboxCount(props.projects);
  useCommand('inbox', () => choose('inbox'));
  // ⌘⇧] and ⌘⇧[ go through Home's views as through a project's, and ⌃1…⌃9 to the nth one the sidebar lists.
  useCommand(['nextView', 'previousView', ...VIEW_SLOTS], (id) => {
    const slot = (VIEW_SLOTS as readonly string[]).indexOf(id);
    if (slot !== -1) {
      const view = options[slot];
      if (view && !view.disabled) choose(view.id);
      return;
    }
    const open = options.filter((o) => !o.disabled);
    const at = open.findIndex((o) => o.id === shown);
    const step = id === 'nextView' ? 1 : -1;
    const next = open[stepIndex(at, step, open.length)];
    if (next) choose(next.id);
  });
  return (
    <>
      {/* Home's views are listed in the sidebar, as a project's are. */}
      <SidebarSlot place="views">
        <SidebarNav
          arrange={arrange}
          entries={options.map((o, i) => {
            const key = VIEW_SLOTS[i];
            return {
              id: o.id,
              label: o.label,
              icon: o.icon,
              current: o.id === shown,
              disabled: o.disabled,
              count: o.id === 'inbox' && waiting > 0 ? String(waiting) : undefined,
              dot: o.id === 'inbox' && waiting > 0,
              shortcut: key ? commandShortcut(key) : undefined,
              onClick: () => choose(o.id),
            };
          })}
        />
      </SidebarSlot>
      <TitleBarSlot>
        <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 pl-1 font-medium text-muted">
          <span className="shrink-0 font-semibold text-foreground">Home</span>
          <CaretRightIcon aria-hidden className="size-3 shrink-0 text-faint" />
          <span className="truncate">{HOME_TABS.find((o) => o.id === shown)?.label}</span>
        </nav>
        <Button
          className="ml-auto"
          title={newProject ? `New project (${newProject})` : 'New project'}
          onClick={props.onCreate}
        >
          <PlusIcon /> New project
        </Button>
      </TitleBarSlot>
      {shown === 'overview' && <HomeOverview {...props} />}
      {shown === 'inbox' && <InboxView projects={props.projects} actions={props.actions} onOpen={props.onOpen} />}
      {shown === 'team' && <WorkforceView projects={props.projects} onOpen={props.onOpen} />}
      {shown === 'chat' && <HomeChat />}
      {shown === 'automations' && <AutomationsView project={null} projects={props.projects} />}
      {shown === 'memory' && <VaultView project={props.currentProject} />}
    </>
  );
}

/** An agent running on this Mac, where it works and what it does. */
export type AtWork = {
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
export type Need = {
  key: string;
  project: Project;
  lead: ReactNode;
  title: ReactNode;
  meta: ReactNode;
  action: string;
  run: () => void;
};

function HomeOverview({ user, projects, loadingIcons, onOpen, onCreate, onOpenAccounts }: HomeProps) {
  const [running, setRunning] = useState<AgentProcess[] | null>(() => peek('home.agents'));
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [usage, setUsage] = useState<UsageReport | null>(() => peek('home.usage'));
  const [sessions, setSessions] = useState<Record<string, Session[]>>(() =>
    Object.fromEntries(projects.map((p) => [p.id, peek<{ sessions: Session[] }>(`sessions:${p.id}`)?.sessions ?? []])),
  );
  // Each project folder's own branch, for an agent at work there rather than in a session.
  const [branches, setBranches] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(
      projects.map((p) => [p.id, peek<{ branch: string | null }>(`sessions:${p.id}`)?.branch ?? null]),
    ),
  );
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
  useEffect(() => {
    void api.usageReport(30).then(
      (report) => setUsage(keep('home.usage', report)),
      () => {},
    );
  }, []);
  // Focus reads both again already: no catch-up call on coming back.
  useInterval(load, 15_000, { onReturn: false });
  useInterval(loadSessions, 30_000, { onReturn: false });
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
            <PlusIcon /> New project
          </Button>
        </div>
      </div>
    );
  }

  const data: HomeData = {
    user: user ?? null,
    atWork: running === null ? null : atWork,
    needs: needsOf(projects, atWork, onOpen),
    usage,
    loadingIcons,
    onOpen,
  };
  return (
    <HomeContext value={data}>
      <HomeDashboard projects={projects} onOpen={onOpen} onOpenAccounts={onOpenAccounts} />
    </HomeContext>
  );
}

export const STATE_NAMES: Record<AgentState, string> = { ...AGENT_STATE_NAMES, done: 'done with its turn' };

/** An agent at work: its mark, its session and how long it has run, where, and what it does now. */
export function AgentTile({ work, onOpen }: { work: AtWork; onOpen?: () => void }) {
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

const URGENCY: Record<AgentState, number> = { waiting: 0, stopped: 1, working: 2, done: 3, idle: 4 };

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
      if (task.archived || task.status !== reviewColumn(project)) continue;
      const pr = refOfUrl(task.pullRequest);
      needs.push({
        key: `review:${task.id}`,
        project,
        lead: <GitPullRequestIcon className="size-4" />,
        title: `Review ${pr ? `${pr} · ` : ''}${task.title}`,
        meta: [project.name, keyOf(project, task), 'in review'].filter(Boolean).join(' · '),
        action: 'Review',
        run: () => (task.pullRequest ? void openUrl(task.pullRequest) : onOpen(project.id, 'tasks')),
      });
    }
  }
  const today = localDay();
  for (const project of projects) {
    for (const task of project.tasks) {
      if (task.archived || isDone(project, task.status) || !task.due || task.due >= today) continue;
      needs.push({
        key: `late:${task.id}`,
        project,
        lead: <CalendarDotsIcon className="size-4 text-danger" />,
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

export function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 5) return 'Working late';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five'];

export function summary(atWork: AtWork[], tasks: number, projects: number): string {
  const waiting = atWork.filter((w) => w.state === 'waiting').length;
  const agents = atWork.length > 0 ? `${plural(atWork.length, 'agent')} at work` : 'No agent running';
  const asks = waiting > 0 ? `, ${WORDS[waiting] ?? waiting} waiting for you` : '';
  return `${agents}${asks}. ${plural(tasks, 'task')} in progress across ${plural(projects, 'project')}.`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}
