import {
  Brain,
  CalendarClock,
  ChevronRight,
  Globe,
  LayoutGrid,
  MessageSquare,
  Plug,
  Plus,
  ScrollText,
  Settings2,
  Users,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import { AGENT_NAMES, type AgentProcess, type Project, api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { baseName, formatDuration } from '@/lib/format';
import { isStarted, shownServices } from '@/lib/tasks';

import {
  HermesAutomations,
  HermesChat,
  HermesDashboard,
  HermesIntegrations,
  HermesLogs,
  HermesStarting,
  useHermesState,
} from './HermesTabs';
import { HermesConfiguration } from './HermesView';
import { HomeStats } from './HomeStats';
import { ProjectLogo } from './ProjectLogo';
import type { ProjectTab } from './ProjectView';
import { ProviderIcon } from './ProviderIcon';
import { SkeletonList } from './Skeleton';
import { useInterval } from './statusbar/Segment';
import { StatusIcon, statusColor } from './StatusIcon';
import { type TabOption, Tabs } from './Tabs';
import { WorkforceView } from './team/WorkforceView';
import { TitleBarSlot } from './TitleBar';
import { Button } from './ui';
import { VaultView } from './VaultView';

/**
 * AVA's home, like Discord's: what is happening across every project. Your stats first (time, streak, level, badges),
 * then the agents working right now and where, the tasks in progress, then the projects themselves.
 */
type HomeProps = {
  /** The project open before the home: its notes come first in the memory. */
  currentProject?: string;
  projects: Project[];
  loadingIcons: ReadonlySet<string>;
  onOpen: (projectId: string, tab: ProjectTab) => void;
  onCreate: () => void;
};

type HomeTab =
  | 'overview'
  | 'team'
  | 'chat'
  | 'dashboard'
  | 'automations'
  | 'integrations'
  | 'logs'
  | 'memory'
  | 'configuration';
const HOME_TABS: TabOption<HomeTab>[] = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'team', label: 'Team', icon: Users },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'dashboard', label: 'Dashboard', icon: Globe },
  { id: 'automations', label: 'Automations', icon: CalendarClock },
  { id: 'integrations', label: 'Integrations', icon: Plug },
  { id: 'logs', label: 'Logs', icon: ScrollText },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'configuration', label: 'Configuration', icon: Settings2 },
];
/** Tabs saved before Hermes's tabs were split. */
const RENAMED: Record<string, HomeTab> = { conversations: 'chat', hermes: 'configuration' };
const HOME_TAB_KEY = 'ava.home.tab';
/** The tabs that show a running Hermes: hidden without one, closed while it starts. */
const HERMES_TABS = new Set<HomeTab>(['chat', 'dashboard', 'automations', 'integrations', 'logs']);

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
  return (
    <>
      <TitleBarSlot>
        <Tabs label="Home views" value={shown} options={options} onChange={choose} compact className="ml-1" />
      </TitleBarSlot>
      {shown === 'overview' && <HomeOverview {...props} />}
      {shown === 'team' && <WorkforceView projects={props.projects} onOpen={props.onOpen} />}
      {waiting && <HermesStarting state={hermes.state} onStarted={hermes.reload} />}
      {!waiting && shown === 'chat' && <HermesChat />}
      {!waiting && shown === 'dashboard' && <HermesDashboard />}
      {!waiting && shown === 'automations' && <HermesAutomations />}
      {!waiting && shown === 'integrations' && <HermesIntegrations projects={props.projects} />}
      {!waiting && shown === 'logs' && <HermesLogs />}
      {shown === 'memory' && <VaultView project={props.currentProject} />}
      {shown === 'configuration' && <HermesConfiguration />}
    </>
  );
}

function HomeOverview({ projects, loadingIcons, onOpen, onCreate }: HomeProps) {
  const [running, setRunning] = useState<AgentProcess[] | null>(() => peek('home.agents'));
  const load = useCallback(() => {
    api.resources().then(
      (r) => setRunning(keep('home.agents', r.agents)),
      () => setRunning([]),
    );
  }, []);
  useEffect(() => {
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);
  useInterval(load, 15_000);

  if (projects.length === 0) {
    return (
      <div className="grid flex-1 place-items-center">
        <div className="flex max-w-xs flex-col items-center gap-3 text-center">
          <h1 className="font-medium">No projects yet</h1>
          <p className="text-muted">A project gathers the services it is made of and the repositories behind them.</p>
          <Button variant="primary" onClick={onCreate}>
            <Plus /> New project
          </Button>
        </div>
      </div>
    );
  }

  const openSessions = (project: Project | null) => (project ? () => onOpen(project.id, 'sessions') : undefined);
  const working = (running ?? []).map((agent) => ({ agent, place: placeOf(agent, projects) }));
  const inProgress = projects.flatMap((project) =>
    project.tasks.filter((t) => isStarted(t.status) && !t.archived).map((task) => ({ project, task })),
  );

  return (
    <div className="min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-6xl flex-col gap-10 px-10 py-10">
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-[-0.015em]">{greeting()}</h1>
          <p className="text-muted">{summary(working.length, inProgress.length, projects.length)}</p>
        </header>

        <HomeStats projects={projects} onOpen={(id) => onOpen(id, 'overview')} />

        <Section title="Agents at work" count={running === null ? null : working.length}>
          {running === null && <SkeletonList rows={2} label="Looking for running agents" />}
          {running !== null && working.length === 0 && (
            <p className="px-4 py-3 text-muted">
              No agent is running. Start one from a project’s Sessions tab: each works on a branch of its own.
            </p>
          )}
          {working.map(({ agent, place }) => (
            <Row key={agent.pid} onClick={openSessions(place.project)} title={agent.cwd ?? undefined}>
              <ProviderIcon kind={agent.kind} className="size-4" />
              <span className="shrink-0 font-medium">{AGENT_NAMES[agent.kind]}</span>
              <span className="min-w-0 truncate text-muted">
                {place.project ? place.project.name : (place.folder ?? 'Outside a project')}
                {place.session && <span className="font-mono text-xs"> · {place.session}</span>}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted tabular-nums">
                <span className="size-1.5 animate-pulse rounded-full bg-success" />
                {formatDuration(agent.elapsed)}
              </span>
            </Row>
          ))}
        </Section>

        <Section title="In progress" count={inProgress.length}>
          {inProgress.length === 0 && <p className="px-4 py-3 text-muted">No task in progress.</p>}
          {inProgress.map(({ project, task }) => (
            <Row key={task.id} onClick={() => onOpen(project.id, 'tasks')}>
              <StatusIcon status={task.status} className={statusColor(task.status)} />
              <span className="min-w-0 truncate">{task.title}</span>
              <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted">
                <ProjectLogo project={project} loading={false} className="size-4 bg-active text-[9px]" />
                {project.name}
              </span>
            </Row>
          ))}
        </Section>

        <section className="flex flex-col gap-3">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
            Projects <span className="font-normal text-muted tabular-nums">{projects.length}</span>
          </h2>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            {projects.map((project) => {
              const open = project.tasks.filter(
                (t) => t.status !== 'done' && t.parentId === null && !t.archived,
              ).length;
              const services = shownServices(project.services).length;
              return (
                <li key={project.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(project.id, 'overview')}
                    className="group flex w-full items-center gap-3 rounded-lg border border-border bg-panel px-3.5 py-3 text-left transition-colors duration-100 hover:border-border-strong hover:bg-hover/40"
                  >
                    <ProjectLogo
                      project={project}
                      loading={loadingIcons.has(project.id)}
                      className="size-9 bg-active text-sm"
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{project.name}</span>
                      <span className="truncate text-xs text-muted">
                        {[plural(open, 'open task'), plural(services, 'service')].join(' · ')}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-faint transition-transform duration-100 group-hover:translate-x-0.5" />
                  </button>
                </li>
              );
            })}
            <li>
              <button
                type="button"
                onClick={onCreate}
                className="flex h-full min-h-[62px] w-full items-center justify-center gap-2 rounded-lg border border-dashed border-border text-muted transition-colors duration-100 hover:border-border-strong hover:text-foreground"
              >
                <Plus className="size-4" /> New project
              </button>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}

function Section({ title, count, children }: { title: string; count: number | null; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
        {title}
        {count !== null && <span className="font-normal text-muted tabular-nums">{count}</span>}
      </h2>
      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">{children}</div>
    </section>
  );
}

function Row({ onClick, title, children }: { onClick?: () => void; title?: string; children: ReactNode }) {
  const className = 'flex h-11 w-full items-center gap-2.5 px-4 text-left';
  if (!onClick) {
    return (
      <div className={className} title={title}>
        {children}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`${className} transition-colors duration-100 hover:bg-hover/40`}
    >
      {children}
    </button>
  );
}

/** The project an agent works for: in its folder, or in one of its sessions (`~/ava/sessions/<folder>/<name>`). */
function placeOf(agent: AgentProcess, projects: Project[]) {
  const cwd = agent.cwd ?? '';
  const inside = (root: string) => cwd === root || cwd.startsWith(`${root}/`);
  for (const project of projects) {
    if (!project.path) continue;
    if (inside(project.path)) return { project, session: null, folder: null };
    const match = /\/ava\/sessions\/([^/]+)\/([^/]+)/.exec(cwd);
    if (match && match[1] === baseName(project.path)) return { project, session: match[2] ?? null, folder: null };
  }
  return { project: null, session: null, folder: agent.folder ? baseName(agent.folder) : null };
}

function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 5) return 'Working late';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function summary(agents: number, tasks: number, projects: number): string {
  const parts = [
    agents > 0 ? `${plural(agents, 'agent')} at work` : 'No agent running',
    `${plural(tasks, 'task')} in progress`,
    `across ${plural(projects, 'project')}`,
  ];
  return `${parts.join(', ')}.`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}
