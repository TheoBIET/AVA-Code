import { ChevronRight, Code2, GitPullRequest, ImageIcon, Plus, Rocket, SquareTerminal } from 'lucide-react';
import { type FormEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react';

import { type Doing, doingOf, lastEventIn } from '@/lib/agentDoing';
import { type Project, type Task, api } from '@/lib/api';
import { useSettingValue, useUserSettingValue } from '@/lib/appearance';
import { useLogoRequest } from '@/lib/logoRequest';
import { optimistic } from '@/lib/optimistic';
import { type TaskAgent, elapsedLabel } from '@/lib/taskAgents';
import { STATUSES, isStarted, keyOf, progress, shownServices } from '@/lib/tasks';
import type { GitHub } from '@/lib/useGitHub';
import type { ProjectActions } from '@/lib/useProjects';

import { AgentMark } from './AgentMark';
import { AssigneeAvatar, AssigneesProvider, AvatarStack, useEveryone } from './Assignees';
import { CoverPicker } from './CoverPicker';
import { FolderField } from './FolderField';
import { GitHubMark } from './GitHubMark';
import { IconPicker } from './IconPicker';
import { MarkdownEditor } from './MarkdownEditor';
import { MonorepoSplit } from './MonorepoSplit';
import { Reveal, Roll, useReducedMotion } from './Motion';
import { Meter, PLATE, PLATE_ROWS, ROW, SectionHead } from './Plates';
import { ProjectBanner } from './ProjectBanner';
import { ProjectLogo } from './ProjectLogo';
import type { ProjectTab } from './projectTabs';
import {
  Activity,
  Commits,
  Contributors,
  Languages,
  Readme,
  Releases,
  RepoNumbers,
  RepoStats,
  Topics,
  useRepoOverview,
} from './RepoOverview';
import { RepoPicker } from './RepoPicker';
import { useProjectEvents } from './room/useRoomAgents';
import { ServiceForm } from './ServiceForm';
import { ServiceRow } from './ServiceRow';
import { Toggle } from './SettingsParts';
import { StatusIcon, statusColor } from './StatusIcon';
import { Tabs } from './Tabs';
import { useTaskAgents } from './TaskCardParts';
import { TaskModal } from './TaskModal';
import { TimeCard } from './TimeCard';
import { TitleBarSlot } from './TitleBar';
import { Button, IconButton, Input } from './ui';
import { WebsiteField } from './WebsiteField';

/** settings.json, the user's or the project's: `false` hides the cover drawn above the overview (shown by default). */
const COVER_KEY = 'overview.cover';
/** How far the cover's art slides as the page scrolls: the art is drawn this much taller than its frame. */
const PARALLAX = 24;
/** The in-flight tasks shown before "Open the board" takes over. */
const IN_FLIGHT = 6;

type Props = {
  project: Project;
  actions: ProjectActions;
  github: GitHub;
  onOpenSettings: () => void;
  /** The project on screen, with the overview open: its actions go in the title bar. */
  titleBar: boolean;
  /** The overview is the tab open; hidden, it stays mounted. */
  shown: boolean;
  /** Renaming, from the project's menu. */
  editing: boolean;
  onEditingDone: () => void;
  onTab: (tab: ProjectTab) => void;
  /** Opens a page in AVA's built-in browser. */
  onBrowse: (url: string, title: string) => void;
};

/**
 * A project at a glance: who it is (its logo, its links, its people), what is in flight and who works on it, its
 * services and README; at the right, its time, its next release and its team, then what GitHub says of it.
 */
export function ProjectOverview({
  project,
  actions,
  github,
  onOpenSettings,
  titleBar,
  shown,
  editing,
  onEditingDone,
  onTab,
  onBrowse,
}: Props) {
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const services = shownServices(project.services);
  const repoPaths = [...new Set(project.services.flatMap((s) => (s.repo?.provider === 'github' ? [s.repo.path] : [])))];
  const [repoChoice, setRepoChoice] = useState<string | null>(null);
  const repoPath = repoChoice && repoPaths.includes(repoChoice) ? repoChoice : (repoPaths[0] ?? null);
  const repo = useRepoOverview(repoPath);
  const [editor, setEditor] = useState<string | null>(null);
  useEffect(() => {
    void api.preferredEditor().then(setEditor);
  }, []);
  const cover = useSettingValue(COVER_KEY) !== false;
  const userCover = useUserSettingValue(COVER_KEY);
  const scroller = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLElement>(null);
  const asideTop = useStickyTop(scroller, aside);
  const open = project.tasks.find((t) => t.id === openId);
  const reduced = useReducedMotion();

  // The cover's art slides slower than the page, a few pixels, as the view scrolls away from it.
  useEffect(() => {
    const box = scroller.current;
    if (!box || reduced || !cover) return undefined;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        box.style.setProperty('--cover-shift', `${Math.min(PARALLAX, box.scrollTop * 0.16)}px`),
      );
    };
    box.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      box.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
      box.style.removeProperty('--cover-shift');
    };
  }, [reduced, cover]);

  // A project turns its cover off for itself; turned back on, it follows the user's setting again.
  const setCover = (on: boolean) => {
    let value: boolean | null = false;
    if (on) value = userCover === false ? true : null;
    void optimistic({
      call: () => api.setProjectSetting(project.id, COVER_KEY, value),
      error: 'Couldn’t save the project’s setting',
      id: `project-setting:${COVER_KEY}`,
    });
  };
  const coverSwitch = (
    <label className="flex items-center justify-between gap-3 text-xs text-muted">
      Show a cover on this project
      <Toggle label="Show a cover on this project" on={cover} onChange={setCover} />
    </label>
  );

  return (
    <AssigneesProvider project={project}>
      <div ref={scroller} className={`@container flex-1 overflow-y-auto ${shown ? 'animate-enter' : 'hidden'}`}>
        {titleBar && project.path && (
          <TitleBarSlot>
            <IconButton label="Open in Terminal" onClick={() => void api.openInTerminal(project.id, '')}>
              <SquareTerminal className="size-4" />
            </IconButton>
            <Button onClick={() => void api.openInEditor(project.id, '')}>
              <Code2 /> {editor ? `Open in ${editor}` : 'Open folder'}
            </Button>
          </TitleBarSlot>
        )}
        <div className="mx-auto flex max-w-[1240px] flex-col gap-7 pt-4 pr-8 pb-12 pl-6">
          <div className="flex flex-col">
            {cover && (
              <ProjectBanner
                project={project}
                className="h-[168px] rounded-plate"
                onChange={(banner) => void actions.setProjectBanner(project.id, banner)}
                pickerFooter={coverSwitch}
              />
            )}
            <Header
              project={project}
              actions={actions}
              repo={repo}
              editing={editing}
              shown={shown}
              onEditingDone={onEditingDone}
              onBrowse={onBrowse}
              cover={cover}
              coverSwitch={coverSwitch}
            />
          </div>

          <div className="grid items-start gap-6 @4xl:grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex min-w-0 flex-col gap-7">
              <Reveal>
                <InFlight project={project} onOpenTask={setOpenId} onOpenBoard={() => onTab('tasks')} />
              </Reveal>

              <Reveal order={1}>
                <SectionHead title="Services" count={<Roll value={services.length} />}>
                  <Button variant="ghost" className="h-6 px-2 text-xs" onClick={() => setPicking(true)}>
                    <GitHubMark className="size-3.5!" /> From GitHub
                  </Button>
                  {!adding && (
                    <Button variant="ghost" className="h-6 px-2 text-xs" onClick={() => setAdding(true)}>
                      <Plus className="size-3.5!" /> Add service
                    </Button>
                  )}
                </SectionHead>
                {services.length > 0 || adding ? (
                  <div className={PLATE_ROWS}>
                    {services.map((s) => (
                      <ServiceRow
                        key={s.id}
                        service={s}
                        inspecting={actions.inspecting.has(s.id)}
                        onUpdate={(name, repoUrl) => actions.updateService(project.id, s.id, name, repoUrl)}
                        onRemove={() => void actions.removeService(project.id, s.id)}
                        onInspect={() => void actions.inspectService(project.id, s.parentId ?? s.id)}
                        onIcon={(icon) => void actions.setServiceIcon(project.id, s.id, icon)}
                      />
                    ))}
                    {project.services
                      .filter((s) => s.workspace !== null)
                      .map((monorepo) => (
                        <MonorepoSplit
                          key={monorepo.id}
                          service={monorepo}
                          subServices={project.services.filter((s) => s.parentId === monorepo.id)}
                          onSplit={(paths) => actions.splitService(project.id, monorepo.id, paths)}
                        />
                      ))}
                    {adding && (
                      <ServiceForm
                        submitLabel="Add service"
                        onSubmit={(name, repoUrl) => {
                          // Optimistic: the row shows at once; a refused address comes back in a toast.
                          setAdding(false);
                          return actions.addService(project.id, name, repoUrl);
                        }}
                        onCancel={() => setAdding(false)}
                      />
                    )}
                  </div>
                ) : (
                  <p className={`${PLATE} px-4 py-3.5 text-muted`}>
                    No services yet. A service is one part of the project, like an API, a web app or a worker, and can
                    be linked to its GitHub or GitLab repository.
                  </p>
                )}
              </Reveal>

              {repo.overview?.readmeHtml ? (
                <Reveal order={2}>
                  <SectionHead title={repo.overview.readmePath ?? 'README'}>
                    {repoPaths.length > 1 && (
                      <Tabs
                        label="Repository"
                        value={repoPath ?? ''}
                        options={repoPaths.map((p) => ({ id: p, label: p }))}
                        onChange={setRepoChoice}
                      />
                    )}
                  </SectionHead>
                  <div className={`${PLATE} px-[18px] py-4`}>
                    <Readme repo={repo.overview} />
                  </div>
                </Reveal>
              ) : (
                <Reveal order={2}>
                  <SectionHead title="About" />
                  <div className={`${PLATE} px-[18px] py-3`}>
                    <MarkdownEditor
                      label="Project description"
                      placeholder="Add a description…"
                      value={project.description}
                      onSave={(description) => void actions.updateProject(project.id, project.name, description)}
                    />
                  </div>
                </Reveal>
              )}
            </div>

            <aside ref={aside} style={{ top: asideTop }} className="flex min-w-0 flex-col gap-3.5 @4xl:sticky">
              <Reveal order={1}>
                <TimeCard project={project} />
              </Reveal>
              <Reveal order={2}>
                <NextRelease project={project} onOpen={() => onTab('releases')} />
              </Reveal>
              <Reveal order={3}>
                <TeamPlate project={project} onOpen={() => onTab('team')} />
              </Reveal>
              {repo.overview ? (
                <>
                  <Reveal order={4}>
                    <RepoNumbers repo={repo.overview} />
                  </Reveal>
                  <Reveal order={4}>
                    <Activity repo={repo.overview} />
                  </Reveal>
                  <Reveal order={4}>
                    <Releases repo={repo.overview} />
                  </Reveal>
                  <Reveal order={4}>
                    <Languages repo={repo.overview} />
                  </Reveal>
                  <Reveal order={4}>
                    <Contributors repo={repo.overview} />
                  </Reveal>
                  <Reveal order={4}>
                    <Commits repo={repo.overview} />
                  </Reveal>
                </>
              ) : (
                repo.loading && <AsideSkeleton />
              )}
            </aside>
          </div>
        </div>
      </div>

      {open && (
        <TaskModal
          key={open.id}
          project={project}
          task={open}
          actions={actions}
          onOpen={setOpenId}
          onClose={() => setOpenId(null)}
        />
      )}
      {picking && (
        <RepoPicker
          connected={Boolean(github.account)}
          linkedUrls={new Set(project.services.flatMap((s) => (s.repo ? [s.repo.url] : [])))}
          onAdd={(added) => actions.addServices(project.id, added)}
          onClose={() => setPicking(false)}
          onOpenSettings={onOpenSettings}
        />
      )}
    </AssigneesProvider>
  );
}

/**
 * The project's name and logo, what it is, its links, and its people. Under the cover, the logo rises onto its edge;
 * clicking the logo picks another one.
 */
function Header({
  project,
  actions,
  repo,
  editing,
  shown,
  onEditingDone,
  onBrowse,
  cover,
  coverSwitch,
}: {
  project: Project;
  actions: ProjectActions;
  repo: ReturnType<typeof useRepoOverview>;
  editing: boolean;
  shown: boolean;
  onEditingDone: () => void;
  onBrowse: (url: string, title: string) => void;
  /** The cover is drawn above: the logo sits on its edge, and the cover carries its own "Change cover". */
  cover: boolean;
  coverSwitch: ReactNode;
}) {
  const everyone = useEveryone(project);
  const [picking, setPicking] = useState(false);
  const description = repo.overview?.description || project.description.split('\n').find((l) => l.trim()) || null;
  return (
    <header className={`flex items-start gap-[18px] ${cover ? 'pt-3.5 pl-5' : ''}`}>
      <LogoButton project={project} actions={actions} shown={shown} cover={cover} />
      <div className="flex min-w-0 flex-1 flex-col">
        {editing ? (
          <ProjectNameEditor project={project} actions={actions} onDone={onEditingDone} />
        ) : (
          <h1 className="text-title font-semibold text-balance">{project.name}</h1>
        )}
        {description && <p className="mt-1 text-read text-pretty text-muted">{description.replace(/^#+\s*/, '')}</p>}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          <WebsiteField key={project.website} project={project} actions={actions} />
          <FolderField project={project} actions={actions} />
          {repo.overview && (
            <RepoStats repo={repo.overview} state={repo} onBrowse={onBrowse} website={project.website} />
          )}
          {repo.error && !repo.overview && <span className="text-faint">GitHub: {repo.error}</span>}
        </div>
        {repo.overview && repo.overview.topics.length > 0 && (
          <div className="mt-2.5">
            <Topics topics={repo.overview.topics} />
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-1.5">
        {!cover && (
          <div className="relative">
            <IconButton
              label="Cover and colour"
              aria-expanded={picking}
              onClick={() => setPicking((p) => !p)}
              className={picking ? 'bg-hover text-foreground' : ''}
            >
              <ImageIcon className="size-4" />
            </IconButton>
            {picking && (
              <CoverPicker
                seed={project.id}
                current={project.banner ?? { kind: 'pattern', pattern: 'rings', color: 'auto' }}
                onPick={(banner) => void actions.setProjectBanner(project.id, banner)}
                onClose={() => setPicking(false)}
                footer={coverSwitch}
              />
            )}
          </div>
        )}
        <AvatarStack people={everyone} max={5} size={22} />
      </div>
    </header>
  );
}

/**
 * The project's logo as a button that opens the icon picker: an emoji, an icon in a colour, or a picture, over the
 * website's favicon. On the cover's edge it stands on a thin plate frame with a soft shadow, like an app icon.
 */
function LogoButton({
  project,
  actions,
  shown,
  cover,
}: {
  project: Project;
  actions: ProjectActions;
  shown: boolean;
  cover: boolean;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [asked, take] = useLogoRequest(project.id);
  // "Change icon" from the project's menu: open here, once the overview shows.
  useEffect(() => {
    if (!asked || !shown) return;
    take();
    button.current?.scrollIntoView({ block: 'nearest' });
    setOpen(true);
  }, [asked, shown, take]);
  const logo = (
    <ProjectLogo
      project={project}
      loading={actions.loadingIcons.has(project.id)}
      className={cover ? 'size-[66px] bg-active text-[28px]' : 'size-14 bg-active text-2xl'}
    />
  );
  return (
    <>
      <button
        ref={button}
        type="button"
        title="Change icon"
        aria-label={`Change ${project.name}’s icon`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`group/logo logo-in relative shrink-0 rounded-[30%] outline-offset-4 transition-transform duration-300 ease-spring hover:scale-[1.04] active:scale-[0.97] ${
          cover ? '-mt-[52px] drop-shadow-[0_6px_14px_rgb(0_0_0/0.22)]' : ''
        }`}
      >
        {cover ? <span className="block bg-panel squircle p-[3px]">{logo}</span> : logo}
      </button>
      {open && button.current && (
        <IconPicker
          anchor={button.current}
          current={project.logo ?? null}
          tabs={['emoji', 'symbol', 'upload']}
          label={`${project.name}’s icon`}
          removeLabel={project.icon ? 'Back to the website’s icon' : 'Back to the first letter'}
          onPick={(logo) => void actions.setProjectLogo(project.id, logo)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

const STATUS_LABEL = new Map(STATUSES.map((s) => [s.id, s.label]));

/** The tasks under way, each with who works on it and what it does now, or where it stands. */
function InFlight({
  project,
  onOpenTask,
  onOpenBoard,
}: {
  project: Project;
  onOpenTask: (id: string) => void;
  onOpenBoard: () => void;
}) {
  const agentsOf = useTaskAgents(project);
  const events = useProjectEvents(project.id);
  const newest = useMemo(() => [...events].sort((a, b) => b.at - a.at), [events]);
  const tasks = project.tasks.filter((t) => isStarted(t.status) && !t.archived && t.parentId === null);
  return (
    <section>
      <SectionHead title="In flight" count={<Roll value={tasks.length} />}>
        <button
          type="button"
          onClick={onOpenBoard}
          className="flex items-center rounded-chip text-xs text-muted transition-colors duration-[120ms] hover:text-foreground"
        >
          Open the board <ChevronRight className="size-3.5" />
        </button>
      </SectionHead>
      {tasks.length === 0 ? (
        <p className={`${PLATE} px-4 py-3.5 text-muted`}>
          Nothing in progress. Move a task to In progress on the board.
        </p>
      ) : (
        <div className={`${PLATE_ROWS} @container`}>
          {tasks.slice(0, IN_FLIGHT).map((task) => (
            <FlightRow
              key={task.id}
              project={project}
              task={task}
              agent={agentsOf(task.id)[0] ?? null}
              doing={(path) => {
                const event = lastEventIn(newest, path);
                return event ? doingOf(event) : null;
              }}
              onOpen={() => onOpenTask(task.id)}
            />
          ))}
          {tasks.length > IN_FLIGHT && (
            <button type="button" onClick={onOpenBoard} className={`${ROW} text-xs text-muted hover:bg-hover`}>
              {tasks.length - IN_FLIGHT} more on the board
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function FlightRow({
  project,
  task,
  agent,
  doing,
  onOpen,
}: {
  project: Project;
  task: Task;
  agent: TaskAgent | null;
  doing: (path: string) => Doing | null;
  onOpen: () => void;
}) {
  const { done, total } = progress(project.tasks, task.id);
  const pr = task.pullRequest ? /\/pull\/(\d+)/.exec(task.pullRequest)?.[1] : undefined;
  const now = agent?.status === 'working' && agent.path ? doing(agent.path) : null;
  let where = <span className="text-muted">{STATUS_LABEL.get(task.status)}</span>;
  if (agent?.status === 'waiting') where = <span className="text-warning">Waiting for you</span>;
  else if (agent?.status === 'working') {
    where = now ? (
      <span className="text-muted">
        {now.verb}{' '}
        {now.object && (now.code ? <span className="font-mono text-[11.5px]">{now.object}</span> : now.object)}
      </span>
    ) : (
      <span className="text-muted">
        {agent.name} working{agent.since ? ` · ${elapsedLabel(agent.since)}` : ''}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`${task.title} · ${STATUS_LABEL.get(task.status) ?? ''}`}
      className={`${ROW} group/flight hover:bg-hover`}
    >
      <StatusIcon status={task.status} className={statusColor(task.status)} />
      {keyOf(project, task) && (
        <span className="shrink-0 font-mono text-[11.5px] text-faint">{keyOf(project, task)}</span>
      )}
      <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
      {total > 0 && <Chip>{`${done}/${total}`}</Chip>}
      {pr && (
        <Chip>
          <GitPullRequest className="size-3" />#{pr}
        </Chip>
      )}
      {agent && (
        <AgentMark
          kind={agent.kind}
          bot={agent.bot}
          state={agent.status}
          size={20}
          title={`${agent.name}, ${agent.status === 'waiting' ? 'waiting for you' : agent.status}`}
        />
      )}
      <span className="hidden w-[150px] shrink-0 truncate text-xs @xl:block">{where}</span>
      <ChevronRight
        aria-hidden
        className="-ml-1.5 size-3.5 shrink-0 -translate-x-1 text-faint opacity-0 transition-[opacity,transform] duration-200 ease-out-soft group-hover/flight:translate-x-0 group-hover/flight:opacity-100"
      />
    </button>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="num flex h-[22px] shrink-0 items-center gap-1 rounded-chip bg-hover px-[7px] text-xs text-muted">
      {children}
    </span>
  );
}

/** `v1.4.0` and `1.4.0` are one version. */
const bare = (version: string) => version.trim().replace(/^v(?=\d)/i, '');
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

/** The next version the tasks name: how far along it is, when it is due, and what is left. */
function NextRelease({ project, onOpen }: { project: Project; onOpen: () => void }) {
  const next = useMemo(() => {
    const byVersion = new Map<string, Task[]>();
    for (const task of project.tasks) {
      if (!task.version || task.archived) continue;
      const key = bare(task.version);
      byVersion.set(key, [...(byVersion.get(key) ?? []), task]);
    }
    const open = [...byVersion.entries()].filter(([, tasks]) => tasks.some((t) => t.status !== 'done'));
    open.sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
    const found = open[0];
    if (!found) return null;
    const [version, tasks] = found;
    const due =
      tasks
        .flatMap((t) => (t.due ? [t.due] : []))
        .sort()
        .at(-1) ?? null;
    return { version, tasks, done: tasks.filter((t) => t.status === 'done').length, due };
  }, [project.tasks]);
  if (!next) return null;
  const left = next.tasks.filter((t) => t.status !== 'done');
  return (
    <button
      type="button"
      onClick={onOpen}
      title="Open the releases"
      className={`${PLATE} plate-lift group/release flex w-full flex-col gap-2.5 px-4 py-3.5 text-left`}
    >
      <span className="flex w-full items-center gap-2">
        <Rocket className="size-4 shrink-0 text-muted transition-[transform,color] duration-300 ease-out-soft group-hover/release:translate-x-px group-hover/release:-translate-y-0.5 group-hover/release:text-accent-text" />
        <span className="num font-semibold">{next.version}</span>
        {next.due && <span className="text-faint">due {monthDay.format(new Date(`${next.due}T12:00:00`))}</span>}
        <Roll value={`${next.done} of ${next.tasks.length}`} className="ml-auto text-faint" />
      </span>
      <Meter share={next.done / next.tasks.length} accent draw label={`Release ${next.version}`} />
      <span className="flex flex-col text-xs text-faint">
        {left.slice(0, 3).map((t) => (
          <span key={t.id} className="truncate">
            {t.title}
          </span>
        ))}
        {left.length > 3 && <span>and {left.length - 3} more left</span>}
      </span>
    </button>
  );
}

/** Who is on the project: you, its people, then its bots, each with what they do. */
function TeamPlate({ project, onOpen }: { project: Project; onOpen: () => void }) {
  const everyone = useEveryone(project);
  const people = project.team?.people ?? [];
  if (everyone.length <= 1 && people.length === 0) return null;
  const roleOf = (id: string, kind: string) => {
    if (kind === 'you') return 'You';
    const person = people.find((p) => p.id === id);
    if (person) return person.login ? `@${person.login}` : 'Teammate';
    return everyone.find((a) => a.id === id)?.bot?.role ?? 'Bot';
  };
  return (
    <section className={`${PLATE} flex flex-col p-2`} aria-label="Team">
      {everyone.slice(0, 8).map((a) => (
        <button
          key={a.id}
          type="button"
          onClick={onOpen}
          className="group/member grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-control px-2 py-[5px] text-left transition-colors duration-[120ms] hover:bg-hover"
        >
          <span className="transition-transform duration-300 ease-spring group-hover/member:scale-110">
            <AssigneeAvatar assignee={a} size={22} />
          </span>
          <span className="truncate">{a.name}</span>
          <span className="max-w-32 truncate text-xs text-faint">{roleOf(a.id, a.kind)}</span>
        </button>
      ))}
      {everyone.length > 8 && (
        <button
          type="button"
          onClick={onOpen}
          className="rounded-control px-2 py-[5px] text-left text-xs text-muted hover:bg-hover"
        >
          {everyone.length - 8} more
        </button>
      )}
    </section>
  );
}

function ProjectNameEditor({
  project,
  actions,
  onDone,
}: {
  project: Project;
  actions: ProjectActions;
  onDone: () => void;
}) {
  const [name, setName] = useState(project.name);

  function submit(event: FormEvent) {
    event.preventDefault();
    // Optimistic: the new name shows at once, and the old one comes back if saving fails.
    void actions.updateProject(project.id, name, project.description);
    onDone();
  }

  return (
    <form onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onDone()} className="flex gap-2">
      <Input
        autoFocus
        aria-label="Project name"
        className="h-8 flex-1 text-title font-semibold"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Button variant="ghost" className="h-8" onClick={onDone}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" className="h-8" disabled={name.trim() === ''}>
        Save
      </Button>
    </form>
  );
}

/** The aside while GitHub answers: the shapes of its cards. */
function AsideSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-label="Reading the repository on GitHub">
      <div className="grid grid-cols-2 gap-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-[68px] rounded-plate" />
        ))}
      </div>
      {[120, 96, 72].map((h) => (
        <div key={h} style={{ height: h }} className="skeleton rounded-plate" />
      ))}
    </div>
  );
}

/**
 * One scroll for the page and its aside: a short aside sticks at the top; a tall one scrolls with the page until its
 * bottom shows, then sticks there (a negative `top`), so nothing in it is ever out of reach.
 */
function useStickyTop(scroller: RefObject<HTMLElement | null>, aside: RefObject<HTMLElement | null>): number {
  const GAP = 16;
  const [top, setTop] = useState(GAP);
  useEffect(() => {
    const box = scroller.current;
    const side = aside.current;
    if (!box || !side) return undefined;
    const measure = () => setTop(Math.min(GAP, box.clientHeight - side.offsetHeight - GAP));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(side);
    return () => observer.disconnect();
  });
  return top;
}
