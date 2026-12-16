import { listen } from '@tauri-apps/api/event';
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';
import { useEffect, useState } from 'react';

import { notify } from '@/lib/notify';
import { FILE_MANAGER } from '@/lib/platform';

import { CommandPalette, type PaletteMode } from './components/CommandPalette';
import { CompanionOverlay } from './components/companion/CompanionOverlay';
import { FrameCaptureHost } from './components/design/FrameCaptureHost';
import { DictationIndicator } from './components/DictationIndicator';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HOME_TAB_KEY, HomeView } from './components/HomeView';
import { LaunchUpdate } from './components/LaunchUpdate';
import { NewProjectDialog, type NewProjectKind, type OwnerRef } from './components/NewProjectDialog';
import { type MenuItem, useOverlay } from './components/Overlay';
import { ProfileView } from './components/profile/ProfileView';
import { projectColor } from './components/ProjectBanner';
import { landingTab, toProjectTab } from './components/projectTabs';
import { type ProjectTab, ProjectView } from './components/ProjectView';
import { PullRequestDialog } from './components/PullRequestDialog';
import { ResumeAgents } from './components/ResumeAgents';
import { useGoalLoop } from './components/SessionPanel';
import { SettingsModal, type SettingsSection } from './components/SettingsView';
import { JoinSharedDialog } from './components/SharedBanner';
import { Sidebar } from './components/Sidebar';
import { StarNudge } from './components/StarNudge';
import { StatusBar } from './components/statusbar/StatusBar';
import { TitleBar } from './components/TitleBar';
import { Toaster } from './components/Toaster';
import { followLabel } from './lib/accounts';
import { type Project, api } from './lib/api';
import { zoom } from './lib/appearance';
import { type CommandId, requestOpenFile, runCommand, useCommand, useShortcuts } from './lib/commands';
import { OPEN_COMPANION } from './lib/companion';
import { onServerRun } from './lib/design/events';
import { queueServerRun } from './lib/design/serverRuns';
import { toggleDictation } from './lib/dictation';
import { useInboxAlerts } from './lib/inbox';
import { OPEN_PROJECT_INTEGRATIONS } from './lib/integrations';
import { dismissLaunch, useRememberLaunch } from './lib/launch';
import { followReopens } from './lib/limitResume';
import { MEMBER_RUN_EVENT, type MemberRun, queueRun } from './lib/memberRuns';
import { reportActivity, usePresence } from './lib/presence';
import { requestProject } from './lib/projectRequest';
import { openPull, type PullRef } from './lib/pulls';
import { discardEverywhere, quitApp, saveEverywhere, unsavedEverywhere } from './lib/unsaved';
import { useAccounts } from './lib/useAccounts';
import { useAgents } from './lib/useAgents';
import { useGitHub } from './lib/useGitHub';
import { useProjects } from './lib/useProjects';
import { OPEN_PROJECT_SETTINGS } from './lib/workflow';

/** No projects yet: one empty list, so the inbox does not see a new one each render. */
const NO_PROJECTS: Project[] = [];

function lastPage(): { projectId: string | null; home: boolean; profile: boolean; tab: ProjectTab } {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('ava.page') ?? 'null');
    if (typeof value !== 'object' || value === null) throw new Error('no page');
    const projectId = 'projectId' in value && typeof value.projectId === 'string' ? value.projectId : null;
    const home = 'home' in value && typeof value.home === 'boolean' ? value.home : projectId === null;
    // A view merged into another or taken out since (the Room, MCP, Sessions) leads to where it went.
    const tab = ('tab' in value && toProjectTab(value.tab)) || 'overview';
    const profile = 'profile' in value && value.profile === true;
    return { projectId, home, profile, tab };
  } catch {
    return { projectId: null, home: true, profile: false, tab: 'overview' };
  }
}

const SIDEBAR_KEY = 'ava.sidebar';

/** Whether the sidebar starts folded into its rail: as last left (`hidden` was the rail's old name), else `fallback`. */
function foldedAtLaunch(key: string, fallback: boolean): boolean {
  const saved = localStorage.getItem(key);
  if (saved === 'rail' || saved === 'hidden') return true;
  if (saved === 'full' || saved === 'shown') return false;
  return fallback;
}

/** Home's light: iris, AVA's own. */
const HOME_LIGHT = '#6e73f0';

const PROJECT_COMMANDS: CommandId[] = [
  'project1',
  'project2',
  'project3',
  'project4',
  'project5',
  'project6',
  'project7',
  'project8',
  'project9',
];

export function App() {
  const actions = useProjects();
  const { projects } = actions;
  const github = useGitHub();
  const { primary, accounts: forgeAccounts } = useAccounts();
  // The inbox's count on the Dock icon, and a notification when something new needs the user while AVA is behind.
  useInboxAlerts(projects ?? NO_PROJECTS);
  // A session goal's next prompt goes to its agent.
  useGoalLoop();
  // The page open when AVA last closed, so a relaunch (or a rebuild) lands back on it.
  const [selectedId, setSelectedId] = useState<string | null>(() => lastPage().projectId);
  const [home, setHome] = useState(() => lastPage().home);
  // The user's page, opened from the avatar; it covers home and the projects until one of them is chosen.
  const [profile, setProfile] = useState(() => lastPage().profile);
  const agents = useAgents();
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [projectTab, setProjectTab] = useState<ProjectTab>(() => lastPage().tab);
  useEffect(() => {
    localStorage.setItem('ava.page', JSON.stringify({ projectId: selectedId, home, profile, tab: projectTab }));
  }, [selectedId, home, profile, projectTab]);

  const { confirm, choose } = useOverlay();

  // AVA's launch screen fades once there is something to show, and remembers this AVA for the next launch.
  const loaded = projects !== null;
  useEffect(() => {
    if (loaded) dismissLaunch();
  }, [loaded]);
  useRememberLaunch();

  // The companion's overlay and status bar open its settings from anywhere.
  useEffect(() => {
    const open = () => setSettings('companion');
    window.addEventListener(OPEN_COMPANION, open);
    return () => window.removeEventListener(OPEN_COMPANION, open);
  }, []);

  // A project's MCP tab opens its integrations, to connect a service its `.mcp.json` uses.
  useEffect(() => {
    const open = () => setSettings('projectIntegrations');
    window.addEventListener(OPEN_PROJECT_INTEGRATIONS, open);
    return () => window.removeEventListener(OPEN_PROJECT_INTEGRATIONS, open);
  }, []);

  // A board's column menu opens the project's settings, where its columns are edited.
  useEffect(() => {
    const open = () => setSettings('project');
    window.addEventListener(OPEN_PROJECT_SETTINGS, open);
    return () => window.removeEventListener(OPEN_PROJECT_SETTINGS, open);
  }, []);

  // Quitting with unsaved files: save them, drop them, or stay.
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    let asking = false;
    const stop = listen('ava://quit', () => {
      if (asking) return;
      asking = true;
      void (async () => {
        const { count, projects } = unsavedEverywhere();
        if (count === 0) {
          quitApp();
          return;
        }
        const choice = await choose({
          title: `Save the changes to ${count === 1 ? 'one file' : `${count} files`} before quitting?`,
          body: `In ${projects.join(', ')}. Your changes will be lost if you don’t save them.`,
          choices: [
            { id: 'discard', label: 'Don’t save' },
            { id: 'save', label: count === 1 ? 'Save' : 'Save all' },
          ],
        });
        asking = false;
        if (choice === 'save' && (await saveEverywhere())) quitApp();
        if (choice === 'discard') {
          discardEverywhere();
          quitApp();
        }
      })();
    });
    return () => void stop.then((unlisten) => unlisten());
  }, [choose]);

  async function deleteProject(project: Project) {
    const ok = await confirm({
      title: `Delete ${project.name}?`,
      body: 'Its services, tasks and website go with it. This cannot be undone.',
      confirmLabel: 'Delete project',
      danger: true,
    });
    if (ok) await actions.deleteProject(project.id);
  }

  function projectMenu(project: Project): MenuItem[] {
    const { website } = project;
    return [
      { label: 'Open', onSelect: () => openProject(project.id, 'overview') },
      { label: 'Open tasks', onSelect: () => openProject(project.id, 'tasks') },
      {
        // Inline in the overview, in a small dialog from any other view.
        label: 'Rename…',
        onSelect: () => {
          openProject(project.id);
          requestProject(project.id, 'rename');
        },
      },
      {
        label: 'Change icon',
        onSelect: () => {
          openProject(project.id, 'overview');
          requestProject(project.id, 'logo');
        },
      },
      {
        label: 'Project settings',
        onSelect: () => {
          openProject(project.id);
          setSettings('project');
        },
      },
      'separator',
      {
        label: 'Add repositories…',
        onSelect: () => {
          openProject(project.id, 'overview');
          requestProject(project.id, 'addRepos');
        },
      },
      project.org
        ? {
            label: `Stop following ${project.org.login}`,
            hint: 'Its services stay',
            onSelect: () => void actions.linkOrg(project.id, null),
          }
        : {
            label: `${followLabel(forgeAccounts)}…`,
            onSelect: () => {
              openProject(project.id, 'overview');
              requestProject(project.id, 'followOrg');
            },
          },
      ...(website
        ? ([
            'separator',
            {
              label: 'Open website',
              hint: website.replace(/^https?:\/\//, '').replace(/\/$/, ''),
              onSelect: () => void openUrl(website),
            },
            { label: 'Fetch the logo again', onSelect: () => void actions.refreshProjectIcon(project.id) },
            { label: 'Copy website link', onSelect: () => void navigator.clipboard.writeText(website) },
          ] satisfies MenuItem[])
        : []),
      'separator',
      ...(project.path
        ? ([
            { label: `Show in ${FILE_MANAGER}`, onSelect: () => void revealItemInDir(project.path ?? '') },
            { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(project.path ?? '') },
          ] satisfies MenuItem[])
        : []),
      { label: 'Copy project ID', onSelect: () => void navigator.clipboard.writeText(project.id) },
      'separator',
      { label: 'Delete project…', danger: true, onSelect: () => void deleteProject(project) },
    ];
  }

  function goHome() {
    setHome(true);
    setProfile(false);
    setSettings(null);
  }

  function openProject(id: string, tab?: ProjectTab) {
    setSelectedId(id);
    setHome(false);
    setProfile(false);
    setSettings(null);
    // Another project may not have the add-on open here: its Overview then.
    const target = projects?.find((p) => p.id === id);
    setProjectTab(tab ?? landingTab(target, projectTab));
  }

  // Falls back to the first project when none is chosen or the chosen one was deleted.
  const selected = projects?.find((p) => p.id === selectedId) ?? projects?.[0] ?? null;
  // The projects opened since launch: they stay mounted, so their terminals outlive a visit elsewhere.
  const [opened, setOpened] = useState<string[]>([]);
  if (selected && !home && !opened.includes(selected.id)) setOpened([...opened, selected.id]);
  // A member an agent starts or stops (start_member, or a task the orchestrator gives): its project's view does it,
  // mounted in the background when it was not open yet.
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    const stop = listen<MemberRun>(MEMBER_RUN_EVENT, ({ payload }) => {
      setOpened((list) => (list.includes(payload.projectId) ? list : [...list, payload.projectId]));
      queueRun(payload);
    });
    return () => void stop.then((unlisten) => unlisten());
  }, []);
  // An agent whose usage limit reset and whose terminal or chat is gone: its project's view opens it again.
  useEffect(() => followReopens((id) => setOpened((list) => (list.includes(id) ? list : [...list, id]))), []);
  // The design server's terminal (`design-server-run`): its project's view opens it, mounted if it was not open yet.
  useEffect(
    () =>
      onServerRun((run) => {
        setOpened((list) => (list.includes(run.projectId) ? list : [...list, run.projectId]));
        queueServerRun(run);
      }),
    [],
  );

  useShortcuts();
  const [palette, setPalette] = useState<PaletteMode | null>(null);
  usePresence();
  const shownProject = home || profile || !selected ? null : selected;
  useEffect(() => {
    reportActivity({
      project: shownProject?.name ?? null,
      repository: shownProject?.services.flatMap((s) => (s.repo ? [s.repo.url] : []))[0] ?? null,
    });
  }, [shownProject]);
  // The sidebar, full or folded into its rail (⌥⌘B): one choice for every view, remembered.
  const [rail, setRail] = useState(() => foldedAtLaunch(SIDEBAR_KEY, false));
  function toggleSidebar() {
    localStorage.setItem(SIDEBAR_KEY, rail ? 'full' : 'rail');
    setRail(!rail);
  }
  useCommand(['toggleProjects'], toggleSidebar);
  useCommand(['palette', 'quickOpen', 'commands', 'goToSymbol', 'goToWorkspaceSymbol'], (id) => {
    const modes: Partial<Record<CommandId, PaletteMode>> = {
      quickOpen: 'files',
      commands: 'commands',
      goToSymbol: 'symbols',
      goToWorkspaceSymbol: 'workspace',
    };
    const mode = modes[id] ?? 'all';
    setPalette((open) => (open === mode ? null : mode));
  });
  useCommand(
    [
      'home',
      'inbox',
      'settings',
      'openKeybindings',
      'openSnippets',
      'profile',
      'newProject',
      'joinShared',
      'nextProject',
      'previousProject',
      ...PROJECT_COMMANDS,
      'zoomIn',
      'zoomOut',
      'zoomReset',
      'dictate',
    ],
    (id) => {
      const list = projects ?? [];
      if (id === 'home' || id === 'inbox') {
        // Home opens on the inbox; already there, it switches itself (HomeView listens to the command too).
        if (id === 'inbox') localStorage.setItem(HOME_TAB_KEY, 'inbox');
        setHome(true);
        setProfile(false);
        setSettings(null);
      } else if (id === 'profile') {
        setProfile(true);
        setSettings(null);
      } else if (id === 'settings') setSettings((s) => (s ? null : 'general'));
      else if (id === 'openKeybindings') void api.openKeybindingsFile();
      else if (id === 'openSnippets') {
        void api.openSnippets().catch((e: unknown) => notify.error('Couldn’t open your snippets', e));
      } else if (id === 'newProject') setCreating(true);
      else if (id === 'joinShared') setJoining('');
      else if (id === 'zoomIn') zoom(1);
      else if (id === 'zoomOut') zoom(-1);
      else if (id === 'zoomReset') zoom(0);
      else if (id === 'dictate') toggleDictation(true);
      else if (id === 'nextProject' || id === 'previousProject') {
        if (list.length === 0) return;
        const at = home ? -1 : list.findIndex((p) => p.id === selected?.id);
        const step = id === 'nextProject' ? 1 : -1;
        const next = list[(at + step + list.length) % list.length];
        if (next) openProject(next.id);
      } else {
        const next = list[PROJECT_COMMANDS.indexOf(id)];
        if (next) openProject(next.id);
      }
    },
  );

  const [creating, setCreating] = useState(false);
  /** The join dialog, with the link it starts from. */
  const [joining, setJoining] = useState<string | null>(null);

  /** One repository opens the new project; several, or an organization's, opens it on the repository picker. */
  async function createProject(name: string, kind: NewProjectKind, owner: OwnerRef | null) {
    const project = await actions.createProject(name, '', kind !== 'repo');
    if (!project) return false;
    if (owner) await actions.linkOrg(project.id, owner.login, owner.provider, owner.host);
    openProject(project.id, 'overview');
    if (kind !== 'repo') requestProject(project.id, 'addRepos');
    return true;
  }

  /** A pasted pull request of a repository AVA does not know: a project for it (its clone picked on the overview). */
  async function addRepoFor(pull: PullRef) {
    const project = await actions.createProject(pull.repo, '', true);
    if (!project) return;
    await actions.addService(project.id, pull.repo, `https://${pull.host}/${pull.owner}/${pull.repo}`);
    openProject(project.id, 'overview');
    openPull(pull.url, project.id);
  }

  async function openFolder() {
    const project = await actions.openProjectFolder();
    if (!project) return;
    setCreating(false);
    openProject(project.id);
  }

  // The window's light: the project's colour, iris on Home and on the user's page.
  const light: Record<string, string> = { '--ava-project': shownProject ? projectColor(shownProject) : HOME_LIGHT };

  return (
    <div className="project-light relative flex h-full" style={{ ...light }}>
      {projects && (
        <Sidebar
          loadingIcons={actions.loadingIcons}
          projectMenu={projectMenu}
          projects={projects}
          rail={actions.rail}
          onRail={(next) => void actions.setRail(next)}
          selectedId={selected?.id ?? null}
          onSelect={openProject}
          home={home || !selected}
          onHome={goHome}
          onCreate={() => setCreating(true)}
          settingsOpen={settings !== null}
          onOpenSettings={() => setSettings('general')}
          onOpenAgents={() => setSettings('agents')}
          profileOpen={profile}
          account={primary}
          onOpenProfile={() => {
            setProfile(true);
            setSettings(null);
          }}
          project={shownProject}
          tab={projectTab}
          onTab={(tab) => shownProject && openProject(shownProject.id, tab)}
          onViews={(layout) => shownProject && void actions.setProjectTabs(shownProject.id, layout)}
          onAddons={(addons) => shownProject && void actions.setProjectAddons(shownProject.id, addons)}
          agents={agents}
          onNewSession={() => {
            if (!selected) {
              setCreating(true);
              return;
            }
            // The project's view asks for the session, once it is on screen.
            openProject(selected.id);
            requestAnimationFrame(() => runCommand('newSession'));
          }}
          onSearch={() => setPalette('all')}
          onToggle={toggleSidebar}
          folded={rail}
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* The Code tab's tab strip is its top row: the bar shrinks to the sidebar's top margin there. */}
        <TitleBar
          sidebar={Boolean(projects)}
          compact={Boolean(projects) && !home && !profile && selected !== null && projectTab === 'code'}
          rail={rail}
        />
        {/* No panel: the views sit on the window's ground, their content on plates. */}
        <main className={`flex min-w-0 flex-1 flex-col overflow-hidden ${projects ? 'mr-2' : 'mx-2'}`}>
          {profile && projects && (
            <ErrorBoundary label="The profile">
              <ProfileView
                github={github}
                projects={projects}
                onOpenProject={(id) => openProject(id)}
                onOpenSettings={() => setSettings('accounts')}
              />
            </ErrorBoundary>
          )}
          {/* Every project opened since launch stays mounted, the others hidden: leaving one for another or for Home
              never closes its terminals, nor the agents running in them. */}
          {(projects ?? [])
            .filter((p) => opened.includes(p.id))
            .map((p) => {
              const on = !home && !profile && p.id === selected?.id;
              return (
                <div key={p.id} className={on ? 'contents' : 'hidden'}>
                  <ErrorBoundary label={p.name}>
                    <ProjectView
                      active={on}
                      onDelete={() => void deleteProject(p)}
                      project={p}
                      actions={actions}
                      onOpenSettings={() => setSettings('accounts')}
                      tab={projectTab}
                      onTab={setProjectTab}
                      onJoinShared={setJoining}
                    />
                  </ErrorBoundary>
                </div>
              );
            })}
          {!profile && (home || !selected) && projects && (
            <ErrorBoundary label="Home">
              <HomeView
                projects={projects}
                currentProject={selected?.name}
                user={primary?.name ?? primary?.login ?? null}
                loadingIcons={actions.loadingIcons}
                actions={actions}
                onOpen={openProject}
                onCreate={() => setCreating(true)}
                onOpenAccounts={() => setSettings('accounts')}
              />
            </ErrorBoundary>
          )}
        </main>
        <StatusBar projects={projects ?? []} />
      </div>

      <FrameCaptureHost />

      {joining !== null && (
        <JoinSharedDialog
          link={joining}
          onJoined={(project) => {
            actions.replaceProject(project);
            openProject(project.id);
          }}
          onClose={() => setJoining(null)}
        />
      )}

      {creating && (
        <NewProjectDialog
          onCreate={createProject}
          onOpenFolder={openFolder}
          onOpenSettings={() => {
            setCreating(false);
            setSettings('accounts');
          }}
          onClose={() => setCreating(false)}
        />
      )}

      {palette && projects && (
        <CommandPalette
          mode={palette}
          projects={projects}
          current={selected}
          onOpenProject={(id) => openProject(id)}
          onOpenTask={(id) => openProject(id, 'tasks')}
          onOpenView={(tab) => selected && openProject(selected.id, tab)}
          onOpenFile={(path, line) => {
            if (!selected) return;
            openProject(selected.id, 'code');
            // After the project view is on screen.
            requestAnimationFrame(() => requestOpenFile(path, line));
          }}
          onJoinShared={setJoining}
          onOpenPull={(pull, projectId) => openPull(pull.url, projectId)}
          onAddRepo={(pull) => void addRepoFor(pull)}
          onClose={() => setPalette(null)}
        />
      )}

      {settings && (
        <SettingsModal
          github={github}
          agents={agents}
          projects={projects ?? []}
          project={home || profile ? null : (selected ?? null)}
          initial={settings}
          onClose={() => setSettings(null)}
          onRepos={(id, request) => {
            if (request === 'unfollowOrg') {
              void actions.linkOrg(id, null);
              return;
            }
            openProject(id, 'overview');
            requestProject(id, request);
          }}
        />
      )}

      <LaunchUpdate />
      <DictationIndicator />
      <PullRequestDialog />
      <CompanionOverlay onOpenSettings={() => setSettings('companion')} />
      <ResumeAgents projects={projects} onOpen={(id) => openProject(id, 'code')} />

      <StarNudge projects={projects ?? []} />

      <Toaster />
    </div>
  );
}
