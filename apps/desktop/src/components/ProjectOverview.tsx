import {
  CaretRightIcon,
  CaretUpDownIcon,
  DownloadSimpleIcon,
  GitPullRequestIcon,
  ImageIcon,
  PlusIcon,
  RocketIcon,
  StackIcon,
  TerminalWindowIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { type Doing, doingOf, lastEventIn } from '@/lib/agentDoing';
import { type Project, type RepoSummary, type Service, type Task, api } from '@/lib/api';
import { useSettingValue, useUserSettingValue } from '@/lib/appearance';
import { type Forge, forgeName, forgesOf, projectForge } from '@/lib/forge';
import { optimistic } from '@/lib/optimistic';
import { useProjectRequest } from '@/lib/projectRequest';
import { refOfUrl } from '@/lib/pulls';
import { focusedAmong, focusedService, hostedRepos, isMultiRepo, repoKey, repoServices } from '@/lib/repos';
import { type TaskAgent, elapsedLabel } from '@/lib/taskAgents';
import { isDone, isStarted, keyOf, progress, shownServices, startColumn, statusLabel } from '@/lib/tasks';
import { useAccounts } from '@/lib/useAccounts';
import { useGitLabAccounts } from '@/lib/useGitLab';
import type { ProjectActions } from '@/lib/useProjects';

import { AgentMark } from './AgentMark';
import { AssigneeAvatar, AssigneesProvider, AvatarStack, useEveryone } from './Assignees';
import { CoverPicker } from './CoverPicker';
import { FolderField } from './FolderField';
import { ProviderMark } from './GitLabMark';
import { IconPicker } from './IconPicker';
import { MarkdownEditor } from './MarkdownEditor';
import { MonorepoSplit } from './MonorepoSplit';
import { Reveal, Roll, useReducedMotion } from './Motion';
import { useOverlay } from './Overlay';
import { Meter, PLATE, PLATE_ROWS, ROW, SectionHead } from './Plates';
import { ProjectBanner } from './ProjectBanner';
import { ProjectLogo } from './ProjectLogo';
import type { ProjectTab } from './projectTabs';
import { RailwayPlate } from './railway/RailwayPlate';
import { ProjectNameEditor } from './RenameProject';
import {
  Activity,
  AllRepoNumbers,
  AllReposStats,
  Commits,
  Contributors,
  type KeptRead,
  Languages,
  LatestReleases,
  Readme,
  Releases,
  RepoList,
  RepoNumbers,
  RepoStats,
  Topics,
  allLanguages,
  useProfileReadme,
  useRepoOverview,
  useReposSummary,
} from './RepoOverview';
import { RepoPicker } from './RepoPicker';
import { CloneFailures, FolderPlanDialog, FollowOrgDialog, OrgSuggestions, useAllRepos, useCloning } from './RepoTools';
import { useProjectEvents } from './room/useRoomAgents';
import { ServiceForm } from './ServiceForm';
import { ServiceRow } from './ServiceRow';
import { Toggle } from './SettingsParts';
import { SideLayout } from './SideLayout';
import { Skeleton } from './Skeleton';
import { ColumnIcon } from './StatusIcon';
import { Tabs } from './Tabs';
import { useTaskAgents } from './TaskCardParts';
import { TaskModal } from './TaskModal';
import { TimeCard } from './TimeCard';
import { TitleBarSlot } from './TitleBar';
import { Button, IconButton, Select } from './ui';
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
  onOpenSettings: () => void;
  /** The project on screen, with the overview open: its actions go in the title bar. */
  titleBar: boolean;
  /** The overview is the tab open; hidden, it stays mounted. */
  shown: boolean;
  /** Renaming inline, from the project's menu or a click on its name. */
  editing: boolean;
  onEdit: () => void;
  onEditingDone: () => void;
  onTab: (tab: ProjectTab) => void;
  /** Opens a page in AVA's built-in browser. */
  onBrowse: (url: string, title: string) => void;
};

/**
 * A project at a glance: who it is (its logo, its links, its people), what is in flight and who works on it, its
 * services and README; at the right, its time, its next release and its team, then what its forge (GitHub or GitLab) says of it.
 */
export function ProjectOverview({
  project,
  actions,
  onOpenSettings,
  titleBar,
  shown,
  editing,
  onEdit,
  onEditingDone,
  onTab,
  onBrowse,
}: Props) {
  const [adding, setAdding] = useState(false);
  // The repository picker: every repository the user reaches on GitHub or on a GitLab, or an organization's (a GitLab
  // group's), ticked at first.
  const [picking, setPicking] = useState<{
    provider: 'github' | 'gitlab' | null;
    host: string | null;
    owner: string | null;
    preselect: boolean;
    propose: boolean;
  } | null>(null);
  const gitLabAccounts = useGitLabAccounts();
  const { accounts, primary } = useAccounts();
  const [following, setFollowing] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const services = shownServices(project.services);
  const { cloning, clone, missing, failures, dismiss } = useCloning(project, actions);
  // Repositories by the key the backend reads them with: `owner/name` on GitHub, `host/path` on a GitLab.
  const repoPaths = [...new Set(project.services.flatMap((s) => (s.repo ? [repoKey(s.repo)] : [])))];
  const [repoChoice, setRepoChoice] = useState<string | null>(null);
  // A project of several repositories: the header's switcher picks the one the header and the side column show (the
  // one Source control and Releases follow too), or all of them; the README's tabs pick only the README.
  const several = isMultiRepo(project);
  const [allOn, setAll] = useAllRepos(project.id, 'overview', false);
  const all = several && allOn;
  const focused = focusedAmong(project, hostedRepos(project));
  // A project of one repository: the repository the other views follow, else the first; its README tabs pick the
  // repository of the whole page, as before.
  const otherRepo = focusedService(project)?.repo;
  const otherFocus = otherRepo ? repoKey(otherRepo) : undefined;
  const fallback = otherFocus && repoPaths.includes(otherFocus) ? otherFocus : (repoPaths[0] ?? null);
  const chosen = repoChoice && (repoChoice === PROFILE || repoPaths.includes(repoChoice)) ? repoChoice : null;
  const focusedKey = focused?.repo ? repoKey(focused.repo) : null;
  const repoPath = several ? focusedKey : (chosen ?? fallback);
  const org = project.org?.login ?? null;
  const orgSource = {
    provider: project.org?.provider ?? null,
    host: project.org?.provider === 'gitlab' ? (project.org.host ?? 'gitlab.com') : null,
  };
  // Where repositories are picked from: each forge the user has an account on or the project has repositories on.
  const pickForges = new Set([...accounts.map((a) => a.forge), ...forgesOf(project)]);
  const pickSources: (Forge | null)[] = pickForges.size
    ? (['github', 'gitlab'] as const)
        .filter((f) => pickForges.has(f))
        .sort((a, b) => Number(b === primary?.forge) - Number(a === primary?.forge))
    : [null];
  // GitLab groups have no profile README.
  const githubOrg = project.org?.provider === 'gitlab' ? null : org;
  // "Add repositories…" and "Follow an organization…" from the project's menu: here, once the overview shows.
  const [addAsked, takeAdd] = useProjectRequest(project.id, 'addRepos');
  const [followAsked, takeFollow] = useProjectRequest(project.id, 'followOrg');
  const [folderAsked, takeFolder] = useProjectRequest(project.id, 'parentFolder');
  useEffect(() => {
    if (!folderAsked || !shown) return;
    takeFolder();
    setPlanning(true);
  }, [folderAsked, shown, takeFolder]);
  useEffect(() => {
    if (!addAsked || !shown) return;
    takeAdd();
    // A new organization's project starts with its repositories ticked.
    setPicking({
      ...orgSource,
      owner: org,
      preselect: org !== null && repoServices(project).length === 0,
      propose: true,
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the org's provider and host come with `org` and `project`
  }, [addAsked, shown, takeAdd, org, project]);
  useEffect(() => {
    if (!followAsked || !shown) return;
    takeFollow();
    setFollowing(true);
  }, [followAsked, shown, takeFollow]);
  const repo = useRepoOverview(all ? null : repoPath);
  const summary = useReposSummary(all ? repoPaths : null);
  const profile = useProfileReadme(all && githubOrg ? githubOrg : null);
  const profileWaits = all && githubOrg !== null && profile.syncedAt === null && !profile.error;
  // On "All repositories" the README is the organization's profile, else the first repository's.
  let readmeOf = several ? chosen : null;
  if (readmeOf === PROFILE && !all) readmeOf = null;
  if (readmeOf === null && !all) readmeOf = repoPath;
  else if (readmeOf === null) readmeOf = profile.value || profileWaits ? PROFILE : (repoPaths[0] ?? null);
  const shownPath = all ? null : repoPath;
  const otherReadme = useRepoOverview(readmeOf !== PROFILE && readmeOf !== shownPath ? readmeOf : null);
  const readmeRepo = readmeOf === shownPath ? repo : otherReadme;
  const readmeOptions = [
    ...(all && org && profile.value ? [{ id: PROFILE, label: org }] : []),
    // A GitLab project's key starts with its host: the tab shows its path alone.
    ...repoPaths.map((p) => ({ id: p, label: p.split('/')[0]?.includes('.') ? p.slice(p.indexOf('/') + 1) : p })),
  ];
  const readme = readmeOf === PROFILE ? profile.value : readmeRepo.overview;
  const readmeWaits = readmeOf === PROFILE && profileWaits;
  const pickRepo = (serviceId: string | null) => {
    setRepoChoice(null);
    setAll(serviceId === null);
    if (serviceId) void actions.setRepoFocus(project.id, serviceId);
  };
  const cover = useSettingValue(COVER_KEY) !== false;
  const userCover = useUserSettingValue(COVER_KEY);
  const scroller = useRef<HTMLDivElement>(null);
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
              <TerminalWindowIcon className="size-4" />
            </IconButton>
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
              repos={several ? { all, focused, summary, onPick: pickRepo, services: hostedRepos(project) } : null}
              editing={editing}
              shown={shown}
              onEdit={onEdit}
              onEditingDone={onEditingDone}
              onBrowse={onBrowse}
              cover={cover}
              coverSwitch={coverSwitch}
            />
          </div>

          <SideLayout
            sideWidth={320}
            minWidth={840}
            sideLabel="About the project"
            sideClassName="flex flex-col gap-3.5"
            side={
              <>
                <Reveal order={1}>
                  <TimeCard project={project} />
                </Reveal>
                <Reveal order={2}>
                  <NextRelease project={project} onOpen={() => onTab('releases')} />
                </Reveal>
                {project.railwayProjectId && (
                  <Reveal order={2}>
                    <RailwayPlate project={project} onOpen={() => onTab('railway')} />
                  </Reveal>
                )}
                <Reveal order={3}>
                  <TeamPlate project={project} onOpen={() => onTab('team')} />
                </Reveal>
                {all && summary.value && (
                  <>
                    <Reveal order={4}>
                      <AllRepoNumbers repos={summary.value} />
                    </Reveal>
                    <Reveal order={4}>
                      <LatestReleases repos={summary.value} onOpen={() => onTab('releases')} />
                    </Reveal>
                    <Reveal order={4}>
                      <Languages languages={allLanguages(summary.value)} />
                    </Reveal>
                  </>
                )}
                {all && !summary.value && summary.loading && <AsideSkeleton />}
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
                      <Languages languages={repo.overview.languages} />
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
              </>
            }
          >
            <div className="flex flex-col gap-7">
              <Reveal>
                <InFlight project={project} onOpenTask={setOpenId} onOpenBoard={() => onTab('tasks')} />
              </Reveal>

              <Reveal order={1}>
                <SectionHead title="Services" count={<Roll value={services.length} />}>
                  {missing.length > 1 && (
                    <Button
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      disabled={cloning.size > 0}
                      title={`Clone them into ${project.path ?? 'the project’s folder'}`}
                      onClick={() => void clone(missing.map((s) => s.id))}
                    >
                      <DownloadSimpleIcon className="size-3.5!" /> Clone {missing.length} missing
                    </Button>
                  )}
                  {/* A button per forge the user has an account on, or the project has repositories on: the
                      primary account's first. Without any, one that asks to connect either. */}
                  {pickSources.map((forge) => (
                    <Button
                      key={forge ?? 'any'}
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() =>
                        setPicking({
                          provider: forge,
                          host:
                            forge === 'gitlab'
                              ? (orgSource.host ??
                                (primary?.forge === 'gitlab' ? primary.host : null) ??
                                gitLabAccounts?.[0]?.host ??
                                null)
                              : null,
                          owner: forge && orgSource.provider === forge ? org : null,
                          preselect: false,
                          propose: false,
                        })
                      }
                    >
                      {forge && <ProviderMark provider={forge} className="size-3.5!" />} From {forgeName(forge)}
                    </Button>
                  ))}
                  {!adding && (
                    <Button variant="ghost" className="h-6 px-2 text-xs" onClick={() => setAdding(true)}>
                      <PlusIcon className="size-3.5!" /> Add service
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
                        properties={{
                          project,
                          onChange: (values) => void actions.setServiceProperties(project.id, s.id, values),
                        }}
                        clone={
                          missing.some((m) => m.id === s.id)
                            ? { busy: cloning.has(s.id), onClone: () => void clone([s.id]) }
                            : undefined
                        }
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
                    be linked to its{' '}
                    {forgeName(projectForge(project) ?? (accounts.length ? (primary?.forge ?? null) : null))}{' '}
                    repository.
                  </p>
                )}
                <OrgSuggestions project={project} actions={actions} />
              </Reveal>

              {readmeWaits && (
                <Reveal order={2}>
                  <Skeleton className="h-48 rounded-plate" />
                </Reveal>
              )}
              {!readmeWaits &&
                (readme?.readmeHtml ? (
                  <Reveal order={2}>
                    <SectionHead title={readme.readmePath ?? 'README'}>
                      {readmeOptions.length > 1 && (
                        <ReadmeSwitcher options={readmeOptions} value={readmeOf ?? ''} onChange={setRepoChoice} />
                      )}
                    </SectionHead>
                    <div className={`${PLATE} px-[18px] py-4`}>
                      <Readme repo={readme} />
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
                ))}
            </div>
          </SideLayout>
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
          provider={picking.provider}
          host={picking.host}
          owner={picking.owner}
          preselect={picking.preselect}
          linkedUrls={new Set(project.services.flatMap((s) => (s.repo ? [s.repo.url] : [])))}
          onAdd={async (added) => {
            const ok = await actions.addServices(project.id, added);
            // Several repositories in a folder that is one of them: propose its parent.
            const several = repoServices(project).length + added.length > 1;
            if (ok && picking.propose && several && project.path && !project.parentFolder) setPlanning(true);
            return ok;
          }}
          onClose={() => setPicking(null)}
          onOpenSettings={onOpenSettings}
        />
      )}
      {following && (
        <FollowOrgDialog
          onOpenSettings={onOpenSettings}
          onClose={() => setFollowing(false)}
          onFollow={async (owner) => {
            if (!(await actions.linkOrg(project.id, owner.login, owner.provider, owner.host))) return;
            setFollowing(false);
            setPicking({
              provider: owner.provider,
              host: owner.host,
              owner: owner.login,
              preselect: true,
              propose: true,
            });
          }}
        />
      )}
      {planning && <FolderPlanDialog project={project} actions={actions} onClose={() => setPlanning(false)} />}
      {failures.length > 0 && (
        <CloneFailures
          failures={failures}
          onRetry={(ids) => void clone(ids)}
          onParentFolder={() => setPlanning(true)}
          onClose={dismiss}
        />
      )}
    </AssigneesProvider>
  );
}

/** The README of "All repositories": the organization's profile, rather than one repository's. */
const PROFILE = '@profile';

/**
 * Which README shows: tabs for a few, a menu for more. Repositories of one owner go by their names.
 */
function ReadmeSwitcher({
  options,
  value,
  onChange,
}: {
  /** Repositories by `owner/name`, and the organization's profile. */
  options: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const paths = options.filter((o) => o.id !== PROFILE);
  const owners = new Set(paths.map((o) => o.id.split('/')[0]));
  const shown = options.map((o) =>
    o.id !== PROFILE && owners.size === 1 ? { id: o.id, label: o.label.slice(o.label.indexOf('/') + 1) } : o,
  );
  if (shown.length > 3) {
    return (
      <Select aria-label="README" value={value} onChange={(e) => onChange(e.target.value)} className="text-xs">
        {shown.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </Select>
    );
  }
  return <Tabs label="README" value={value} options={shown} onChange={onChange} />;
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
  onEdit,
  onEditingDone,
  onBrowse,
  cover,
  coverSwitch,
  repos,
}: {
  project: Project;
  actions: ProjectActions;
  repo: ReturnType<typeof useRepoOverview>;
  /** A project of several repositories: the one shown, or all of them, and the switcher between them. */
  repos: ReposChoice | null;
  editing: boolean;
  shown: boolean;
  onEdit: () => void;
  onEditingDone: () => void;
  onBrowse: (url: string, title: string) => void;
  /** The cover is drawn above: the logo sits on its edge, and the cover carries its own "Change cover". */
  cover: boolean;
  coverSwitch: ReactNode;
}) {
  const everyone = useEveryone(project);
  const [picking, setPicking] = useState(false);
  // A project of several repositories says what it is itself, not what one of them is.
  const several = project.parentFolder || project.org;
  const own = project.description.split('\n').find((l) => l.trim()) || null;
  const description = (several ? own : repo.overview?.description || own) || null;
  return (
    <header className={`flex items-start gap-[18px] ${cover ? 'pt-3.5 pl-5' : ''}`}>
      <LogoButton project={project} actions={actions} shown={shown} cover={cover} />
      <div className="flex min-w-0 flex-1 flex-col">
        {editing ? (
          <ProjectNameEditor project={project} actions={actions} onDone={onEditingDone} />
        ) : (
          <h1 className="text-title font-semibold text-balance">
            {/* The name is its own rename button: click it to edit it in place. */}
            <button
              type="button"
              title="Rename"
              onClick={onEdit}
              className="-mx-1.5 cursor-text rounded-control px-1.5 text-left transition-colors duration-[120ms] hover:bg-hover"
            >
              {project.name}
            </button>
          </h1>
        )}
        {description && (
          <p className="mt-1 text-read text-pretty text-muted">
            {description.replace(/^#+\s*/, '').replace(/\*\*|__|`/g, '')}
          </p>
        )}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          <WebsiteField key={project.website} project={project} actions={actions} />
          <FolderField project={project} actions={actions} />
          {project.org && (
            <button
              type="button"
              title={`Follows ${orgPage(project.org).replace('https://', '')}: its new repositories are suggested`}
              onClick={() => project.org && void openUrl(orgPage(project.org))}
              className="flex items-center gap-1.5 text-muted hover:text-foreground"
            >
              <ProviderMark provider={project.org.provider} className="size-3.5" />
              <span className="font-mono text-xs">{project.org.login}</span>
            </button>
          )}
          {repos && <RepoMenu repos={repos} />}
          {repos?.all && repos.summary.value && <AllReposStats repos={repos.summary.value} state={repos.summary} />}
          {repos?.all && repos.summary.error && !repos.summary.value && (
            <span className="text-faint">{repos.summary.error}</span>
          )}
          {repo.overview && (
            <RepoStats repo={repo.overview} state={repo} onBrowse={onBrowse} website={project.website} />
          )}
          {repo.error && !repo.overview && !repos?.all && <span className="text-faint">{repo.error}</span>}
        </div>
        {/* Without an organization's page to link to, every repository's own links. */}
        {repos?.all && !project.org && repos.summary.value && (
          <div className="mt-1.5">
            <RepoList repos={repos.summary.value} />
          </div>
        )}
        {repo.overview && repo.overview.topics.length > 0 && (
          <div className="mt-2.5">
            <Topics topics={repo.overview.topics} repo={repo.overview} />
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

type ReposChoice = {
  all: boolean;
  focused: Service | null;
  summary: KeptRead<RepoSummary[]>;
  /** A repository's service, or null for all of them. */
  onPick: (serviceId: string | null) => void;
  services: Service[];
};

/** The page of the organization (or GitLab group) a project follows. */
function orgPage(org: NonNullable<Project['org']>): string {
  return org.provider === 'gitlab'
    ? `https://${org.host ?? 'gitlab.com'}/${org.login}`
    : `https://github.com/${org.login}`;
}

/** Which repository the header and the side column show, or all of them: a menu, as an organization can hold many. */
function RepoMenu({ repos }: { repos: ReposChoice }) {
  const { openMenuAt } = useOverlay();
  const label = repos.all ? 'All repositories' : (repos.focused?.name ?? 'Repository');
  return (
    <button
      type="button"
      aria-haspopup="menu"
      title="Show one repository, or all of them"
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        openMenuAt(box.left, box.bottom + 4, [
          { label: 'All repositories', icon: StackIcon, checked: repos.all, onSelect: () => repos.onPick(null) },
          'separator',
          ...repos.services.map((s) => ({
            label: s.name,
            hint: s.repo?.path,
            checked: !repos.all && s.id === repos.focused?.id,
            onSelect: () => repos.onPick(s.id),
          })),
        ]);
      }}
      className="-mx-1 flex h-6 items-center gap-1.5 rounded-chip px-1 font-medium text-foreground transition-colors duration-[120ms] hover:bg-hover"
    >
      {repos.all ? (
        <StackIcon className="size-3.5 text-muted" />
      ) : (
        <ProviderMark provider={repos.focused?.repo?.provider ?? 'github'} className="size-3.5" />
      )}
      {label}
      <CaretUpDownIcon className="size-3.5 text-faint" />
    </button>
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
  const [asked, take] = useProjectRequest(project.id, 'logo');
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
  const tasks = project.tasks.filter((t) => isStarted(project, t.status) && !t.archived && t.parentId === null);
  return (
    <section>
      <SectionHead title="In flight" count={<Roll value={tasks.length} />}>
        <button
          type="button"
          onClick={onOpenBoard}
          className="flex items-center rounded-chip text-xs text-muted transition-colors duration-[120ms] hover:text-foreground"
        >
          Open the board <CaretRightIcon className="size-3.5" />
        </button>
      </SectionHead>
      {tasks.length === 0 ? (
        <p className={`${PLATE} px-4 py-3.5 text-muted`}>
          Nothing in progress. Move a task to {statusLabel(project, startColumn(project))} on the board.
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
  const { done, total } = progress(project.tasks, task.id, project);
  const pr = refOfUrl(task.pullRequest);
  const now = agent?.status === 'working' && agent.path ? doing(agent.path) : null;
  let where = <span className="text-muted">{statusLabel(project, task.status)}</span>;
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
      title={`${task.title} · ${statusLabel(project, task.status)}`}
      className={`${ROW} group/flight hover:bg-hover`}
    >
      <ColumnIcon project={project} status={task.status} />
      {keyOf(project, task) && (
        <span className="shrink-0 font-mono text-[11.5px] text-faint">{keyOf(project, task)}</span>
      )}
      <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
      {total > 0 && <Chip>{`${done}/${total}`}</Chip>}
      {pr && (
        <Chip>
          <GitPullRequestIcon className="size-3" />
          {pr}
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
      <CaretRightIcon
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
    const open = [...byVersion.entries()].filter(([, tasks]) => tasks.some((t) => !isDone(project, t.status)));
    open.sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
    const found = open[0];
    if (!found) return null;
    const [version, tasks] = found;
    const due =
      tasks
        .flatMap((t) => (t.due ? [t.due] : []))
        .sort()
        .at(-1) ?? null;
    return { version, tasks, done: tasks.filter((t) => isDone(project, t.status)).length, due };
  }, [project]);
  if (!next) return null;
  const left = next.tasks.filter((t) => !isDone(project, t.status));
  return (
    <button
      type="button"
      onClick={onOpen}
      title="Open the releases"
      className={`${PLATE} plate-lift group/release flex w-full flex-col gap-2.5 px-4 py-3.5 text-left`}
    >
      <span className="flex w-full items-center gap-2">
        <RocketIcon className="size-4 shrink-0 text-muted transition-[transform,color] duration-300 ease-out-soft group-hover/release:translate-x-px group-hover/release:-translate-y-0.5 group-hover/release:text-accent-text" />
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

/** The aside while GitHub or GitLab answers: the shapes of its cards. */
function AsideSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-label="Reading the repository">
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
