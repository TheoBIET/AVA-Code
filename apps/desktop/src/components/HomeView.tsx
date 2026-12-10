import { openUrl } from '@tauri-apps/plugin-opener';
import { CalendarClock, ChevronRight, GitPullRequest, Plus } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { END_EVENTS, WAIT_EVENTS, type Doing, doingOf, lastEventIn } from '@/lib/agentDoing';
import { AGENT_NAMES, type AgentEvent, type AgentProcess, type Project, type Session, api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { commandShortcut } from '@/lib/commands';
import { baseName } from '@/lib/format';
import { useSessionStates } from '@/lib/sessionActivity';
import { dayBefore, hoursLabel } from '@/lib/stats';
import { isStarted, keyOf, shownServices } from '@/lib/tasks';
import { localDay } from '@/lib/timeTracking';

import { Creature, type CreatureState } from './Creature';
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
type HomeTabOption = { id: HomeTab; label: string; disabled?: boolean };
const HOME_TABS: HomeTabOption[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'team', label: 'Team' },
  { id: 'chat', label: 'Chat' },
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'automations', label: 'Automations' },
  { id: 'logs', label: 'Logs' },
  { id: 'memory', label: 'Memory' },
  { id: 'configuration', label: 'Configuration' },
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
  return (
    <>
      <TitleBarSlot>
        <HomeCrumbs value={shown} options={options} onChange={choose} />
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

/**
 * Where you are, quietly: Home, then its views as words, the one open in ink on a faint tint. Arrow keys move between
 * them, as in any tab row.
 */
function HomeCrumbs({
  value,
  options,
  onChange,
}: {
  value: HomeTab;
  options: HomeTabOption[];
  onChange: (tab: HomeTab) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  function onKeyDown(event: KeyboardEvent) {
    const open = options.filter((o) => !o.disabled);
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const at = open.findIndex((o) => o.id === value);
    const next = open[(at + step + open.length) % open.length];
    if (!next) return;
    onChange(next.id);
    list.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  }
  return (
    <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 pl-1">
      <span className="shrink-0 font-semibold">Home</span>
      <ChevronRight aria-hidden className="size-3 shrink-0 text-faint" />
      <div
        ref={list}
        role="tablist"
        aria-label="Home views"
        onKeyDown={onKeyDown}
        className="flex min-w-0 [scrollbar-width:none] items-center gap-px overflow-x-auto"
      >
        {options.map((option) => {
          const selected = option.id === value;
          return (
            <button
              key={option.id}
              type="button"
              role="tab"
              data-tab={option.id}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              disabled={option.disabled}
              onClick={() => onChange(option.id)}
              className={`h-6 shrink-0 press rounded-[7px] px-2 font-medium whitespace-nowrap transition-colors duration-[120ms] disabled:opacity-40 ${
                selected ? 'bg-hover text-foreground' : 'text-muted hover:text-foreground'
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

/** An agent running on this Mac, where it works and what it does. */
type AtWork = {
  agent: AgentProcess;
  project: Project | null;
  session: Session | null;
  /** Its folder's name, outside any project. */
  folder: string | null;
  state: CreatureState;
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
        (data) => setSessions((all) => ({ ...all, [id]: keep(`sessions:${id}`, data).sessions })),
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
    () => (running ?? []).map((agent) => describe(agent, projects, sessions, events, terminals)),
    [running, projects, sessions, events, terminals],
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
  let agents: ReactNode = (
    <div className={`${PLATE} grid grid-cols-[repeat(auto-fill,minmax(max(220px,24.9%),1fr))] overflow-hidden`}>
      {atWork.map((work) => (
        <AgentTile
          key={work.agent.pid}
          work={work}
          onOpen={work.project ? () => onOpen(work.project?.id ?? '', 'sessions') : undefined}
        />
      ))}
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

const STATE_NAMES: Record<CreatureState, string> = {
  working: 'working',
  waiting: 'waiting for you',
  done: 'done with its turn',
  idle: 'idle',
};

/** An agent at work: its creature, its session and how long it has run, where, and what it does now. */
function AgentTile({ work, onOpen }: { work: AtWork; onOpen?: () => void }) {
  const { agent, project, session, folder, state, doing } = work;
  const name = session?.name ?? (project ? AGENT_NAMES[agent.kind] : (folder ?? AGENT_NAMES[agent.kind]));
  const where = project ? project.name : (folder ?? 'Outside a project');
  const branch = session?.branch ?? null;
  return (
    <button
      type="button"
      disabled={!onOpen}
      onClick={onOpen}
      title={agent.cwd ?? undefined}
      className="flex min-w-0 gap-3 p-4 text-left shadow-[-1px_0_0_var(--color-border),0_-1px_0_var(--color-border)] transition-colors duration-[120ms] enabled:hover:bg-hover"
    >
      <Creature kind={agent.kind} state={state} size={40} title={`${AGENT_NAMES[agent.kind]}, ${STATE_NAMES[state]}`} />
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

function DoingLine({ doing, state }: { doing: Doing | null; state: CreatureState }) {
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
          <Creature
            key={w.agent.pid}
            kind={w.agent.kind}
            state={w.state}
            size={20}
            title={`${w.session?.name ?? AGENT_NAMES[w.agent.kind]}, ${STATE_NAMES[w.state]}`}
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
  const folder = !project && agent.folder ? baseName(agent.folder) : null;
  const home = session?.path ?? cwd;
  // A question stays open until the agent moves on, however long you take.
  const newest = cwd ? events.find((e) => e.cwd !== null && inside(e.cwd, home)) : undefined;
  const recent = cwd ? lastEventIn(events, home) : null;
  const terminal = terminals.get(home);
  let state: CreatureState = 'idle';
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
  return { agent, project, session, folder, state, doing, waitingSince };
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
      lead: <Creature kind={work.agent.kind} state="waiting" size={30} />,
      title: work.doing?.object ?? `${AGENT_NAMES[work.agent.kind]} waits for you`,
      meta: [project.name, work.session?.name, since ? `waiting ${hoursLabel((Date.now() - since) / 1000)}` : 'waiting']
        .filter(Boolean)
        .join(' · '),
      action: 'Open',
      run: () => onOpen(project.id, 'sessions'),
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
