import {
  BookOpen,
  ChevronRight,
  Code2,
  Ellipsis,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  PanelRightClose,
  Pencil,
  Plus,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { type FormEvent, lazy, Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';

import { useAgentInterface } from '@/lib/agentInterface';
import { AGENT_NAMES, type AgentKind, type Member, type Project, type ScmAction, api, errorMessage } from '@/lib/api';
import { AUTOFETCH_KEY, ProjectSettings, useSettingValue } from '@/lib/appearance';
import { setBranchStatus } from '@/lib/branchStatus';
import { browserHomePage } from '@/lib/browserNav';
import { ActiveProject, commandShortcut, useCommand, useOpenFileRequest } from '@/lib/commands';
import { watchFolder } from '@/lib/folderWatch';
import { reportActivity } from '@/lib/presence';
import {
  cutOff,
  DEFAULT_RESUME_PROMPT,
  onQueued,
  recordLive,
  RESUME_PROMPT_KEY,
  claudeLaunch,
  resumeArgs,
  resumePrompt,
  takeQueued,
} from '@/lib/resume';
import { setSound, SOUND_KEY } from '@/lib/sessionActivity';
import { AGENT_KEY, agentArgs, CLAUDE_PERMISSIONS_KEY, CODEX_APPROVAL_KEY, sessionAgent } from '@/lib/sessionAgent';
import { shownServices, taskFields } from '@/lib/tasks';
import { useTimeTracking } from '@/lib/timeTracking';
import { reportUnsaved } from '@/lib/unsaved';
import { dirty, isFilePath, type OpenOptions, useEditor } from '@/lib/useEditor';
import type { GitHub } from '@/lib/useGitHub';
import type { ProjectActions } from '@/lib/useProjects';
import { botOf, runtimeOf, useBots } from '@/lib/workforce';

import { CodeView } from './CodeView';
import { type ExplorerRequest, type ExplorerView, FileExplorer } from './FileExplorer';
import { FolderField } from './FolderField';
import { GitHubMark } from './GitHubMark';
import { MarkdownEditor } from './MarkdownEditor';
import { McpView } from './McpView';
import { MemoryView } from './MemoryView';
import { MonorepoSplit } from './MonorepoSplit';
import { useOverlay } from './Overlay';
import { ProjectBanner } from './ProjectBanner';
import { ProjectLogo } from './ProjectLogo';
import { PROJECT_TABS, type ProjectTab } from './projectTabs';
import { RailwayView } from './RailwayView';
import { ReleasesView } from './ReleasesView';
import {
  Activity,
  Commits,
  Contributors,
  Languages,
  Readme,
  Releases,
  RepoStats,
  Topics,
  useRepoOverview,
  RepoNumbers,
} from './RepoOverview';
import { RepoPicker } from './RepoPicker';
import { ServiceForm } from './ServiceForm';
import { ServiceRow } from './ServiceRow';
import { SessionsView } from './SessionsView';
import { SharedBanner } from './SharedBanner';
import { SidebarSlot } from './SidebarSlot';
import { SkillsView } from './SkillsView';
import { Tabs } from './Tabs';
import { TaskBoard } from './TaskBoard';
import { TeamView } from './team/TeamView';
import { type PanelState, loadPanel, newPanelTerminal, savePanel } from './TerminalPanel';
import { TimeCard } from './TimeCard';
import { TitleBarSlot } from './TitleBar';
import { Button, IconButton, Input } from './ui';
import { WebsiteField } from './WebsiteField';
import { WorkspaceRail } from './WorkspaceRail';

type Props = { project: Project; actions: ProjectActions };
const synced = new Set<string>();

export type { ProjectTab } from './projectTabs';
type ViewProps = Props & {
  github: GitHub;
  onOpenSettings: () => void;
  tab: ProjectTab;
  onTab: (tab: ProjectTab) => void;
  /** Asks, then deletes the project. */
  onDelete: () => void;
  /** On screen: a project opened before stays mounted, hidden, so its terminals keep running. */
  active: boolean;
  /** Opens the join dialog on a shared project's link. */
  onJoinShared: (link: string) => void;
};

// The 3D room is heavy: its own chunk, loaded when the tab first opens.
const RoomView = lazy(() => import('./room/RoomView').then((m) => ({ default: m.RoomView })));

const OPEN_ON_START_KEY = 'sessions.openOnProjectOpen';
/** The projects that got their default agent session since AVA started. */
const startedProjects = new Set<string>();

export function ProjectView({
  project,
  actions,
  github,
  onOpenSettings,
  tab,
  onTab,
  onDelete,
  active,
  onJoinShared,
}: ViewProps) {
  const [adding, setAdding] = useState(false);
  // Every project has a Railway tab: unlinked, it offers to link one.
  const shownTabs = PROJECT_TABS;
  const services = shownServices(project.services);
  const [picking, setPicking] = useState(false);
  const [explorer, setExplorer] = useExplorerOpen();
  const editorState = useEditor(project.id, project.workspace, project.path !== null, project.path);
  // Its unsaved files, for quitting AVA.
  const { unsaved, saveAll, discard, buffers: editorBuffers } = editorState;
  useEffect(() => {
    reportUnsaved(project.id, {
      name: project.name,
      unsaved,
      saveAll,
      discardAll: () => {
        for (const path of unsaved()) discard(path);
      },
    });
  }, [project.id, project.name, editorBuffers, unsaved, saveAll, discard]);
  useEffect(() => () => reportUnsaved(project.id, null), [project.id]);
  // Open files follow the disk: what agents write shows at once.
  const { diskChanged } = editorState;
  const diskChangedRef = useRef(diskChanged);
  diskChangedRef.current = diskChanged;
  useEffect(
    () => (project.path ? watchFolder(project.id, (change) => diskChangedRef.current(change.paths)) : undefined),
    [project.id, project.path, project.workspace],
  );
  // settings.json's files.autoSave: off, afterDelay (files.autoSaveDelay, 1 s) or onFocusChange (AVA loses focus).
  const autoSave = useSettingValue('files.autoSave');
  const autoSaveDelay = useSettingValue('files.autoSaveDelay');
  useEffect(() => {
    if (autoSave !== 'afterDelay' || unsaved().length === 0) return;
    const delay = typeof autoSaveDelay === 'number' && autoSaveDelay >= 100 ? autoSaveDelay : 1000;
    const timer = window.setTimeout(() => void saveAll(), delay);
    return () => window.clearTimeout(timer);
  }, [autoSave, autoSaveDelay, editorBuffers, unsaved, saveAll]);
  useEffect(() => {
    if (autoSave !== 'onFocusChange') return;
    const blur = () => void saveAll();
    window.addEventListener('blur', blur);
    return () => window.removeEventListener('blur', blur);
  }, [autoSave, saveAll]);
  const overviewScroller = useRef<HTMLDivElement>(null);
  const overviewAside = useRef<HTMLElement>(null);
  const asideTop = useStickyTop(overviewScroller, overviewAside);
  const [explorerRequest, setExplorerRequest] = useState<ExplorerRequest | null>(null);
  // The sessions on the left of the Code tab.
  const [rail, setRail] = useState(() => localStorage.getItem('ava.rail') !== 'hidden');
  function toggleRail() {
    localStorage.setItem('ava.rail', rail ? 'hidden' : 'shown');
    setRail(!rail);
  }
  useEffect(() => {
    reportActivity({
      view: PROJECT_TABS.find((t) => t.id === tab)?.label ?? null,
      session: project.workspace ? (project.workspace.split('/').pop() ?? null) : null,
    });
  }, [tab, project.workspace]);
  async function chooseWorkspace(path: string | null) {
    // Choosing where one already is brings its agent back, as on main (the project's folder) as in a session.
    if (path === project.workspace) {
      const here = path ?? project.path;
      if (here) startAgent(here);
      return;
    }
    // Unsaved changes stay with their worktree: they come back with it.
    await actions.setWorkspace(project.id, path);
    // The project's folder has its agent too: the default session, on main, as in Orca.
    const here = path ?? project.path;
    if (here) startAgent(here);
  }

  // The chime for sessions with news (settings: sessions.sound).
  const sound = useSettingValue(SOUND_KEY) !== false;
  useEffect(() => setSound(sound), [sound]);

  // Time spent on the project, while it is on screen.
  useTimeTracking(project.id, active);

  // git.autofetch: the remotes, fetched now and every three minutes while the project is open.
  const autofetch = useSettingValue(AUTOFETCH_KEY) === true;
  useEffect(() => {
    if (!autofetch || !project.path) return undefined;
    const fetch = () => void api.gitFetch(project.id).catch(() => {});
    fetch();
    const timer = window.setInterval(fetch, 3 * 60_000);
    return () => window.clearInterval(timer);
  }, [autofetch, project.id, project.path]);

  // The editor's open files, for the search's "open editors only" and its replace.
  const openFiles = useMemo(
    () =>
      editorState.tabs
        .filter((t) => isFilePath(t.path))
        .map((t) => ({ path: t.path, dirty: dirty(editorState.buffers.get(t.path)) })),
    [editorState.tabs, editorState.buffers],
  );

  // The bottom panel's terminals (⌃`): they keep running while the Code tab is not shown.
  const [panel, setPanel] = useState<PanelState>(loadPanel);
  const panelHeight = panel.height;
  useEffect(() => savePanel(panelHeight), [panelHeight]);

  // The branch in the status bar, for the project on screen: read again when git's state moves.
  const [gitRead, setGitRead] = useState(0);
  useEffect(() => {
    if (!active || !project.path) return undefined;
    let live = true;
    void api.scmStatus(project.id).then(
      (scm) =>
        live &&
        setBranchStatus(scm && { branch: scm.branch, upstream: scm.upstream, ahead: scm.ahead, behind: scm.behind }),
      () => live && setBranchStatus(null),
    );
    return () => {
      live = false;
    };
  }, [active, project.id, project.path, project.workspace, gitRead]);
  useEffect(() => {
    if (!active || !project.path) return undefined;
    const again = () => setGitRead((n) => n + 1);
    window.addEventListener('focus', again);
    const stop = watchFolder(project.id, (change) => change.git && again());
    return () => {
      window.removeEventListener('focus', again);
      stop();
    };
  }, [active, project.id, project.path]);
  const { choose, openMenuAt } = useOverlay();
  async function gitSync(action: ScmAction) {
    try {
      await api.scmSync(project.id, action);
    } catch (e) {
      await choose({ title: `Git ${action} failed`, body: errorMessage(e), choices: [{ id: 'ok', label: 'OK' }] });
    }
    setGitRead((n) => n + 1);
  }

  // .vscode/settings.json, under the project's own settings: the open folder's (a session's worktree has its own).
  const [folderSettings, setFolderSettings] = useState<Record<string, unknown>>({});
  useEffect(() => {
    if (!project.path) return undefined;
    let live = true;
    const read = () =>
      void api.workspaceSettings(project.id).then(
        (values) => live && setFolderSettings((old) => (JSON.stringify(old) === JSON.stringify(values) ? old : values)),
        () => {},
      );
    read();
    window.addEventListener('focus', read);
    return () => {
      live = false;
      window.removeEventListener('focus', read);
    };
  }, [project.id, project.path, project.workspace]);
  const settings = useMemo(
    () => ({ ...folderSettings, ...(project.settings ?? {}) }),
    [folderSettings, project.settings],
  );

  // Arriving on a session opens its agent (settings: sessions.agent), unless one already runs there.
  // This view is outside its own ProjectSettings: the project's values are read here.
  const own = (key: string, user: unknown) =>
    project.settings && key in project.settings ? project.settings[key] : user;
  const agentSetting = sessionAgent(own(AGENT_KEY, useSettingValue(AGENT_KEY)));
  const claudeMode = own(CLAUDE_PERMISSIONS_KEY, useSettingValue(CLAUDE_PERMISSIONS_KEY));
  const codexMode = own(CODEX_APPROVAL_KEY, useSettingValue(CODEX_APPROVAL_KEY));
  const interfaceOf = useAgentInterface();
  /** Opens the folder's agent (or shows the one running there); `show` brings the Code tab up. */
  function startAgent(workspace: string, show = true) {
    if (agentSetting === 'none') return;
    if (editorState.tabs.some((t) => t.agent && t.workspace === workspace)) {
      const existing = editorState.tabs.find((t) => t.agent && t.workspace === workspace);
      if (existing && show) editorState.setActive(existing.path);
      if (show) onTab('code');
      return;
    }
    const name = workspace.split('/').pop() ?? '';
    if (interfaceOf(agentSetting) === 'chat') {
      editorState.openChat(`${AGENT_NAMES[agentSetting]} · ${name}`, agentSetting, workspace);
      if (show) onTab('code');
      return;
    }
    const args = agentArgs(agentSetting, agentSetting === 'claude' ? claudeMode : codexMode);
    const launch = agentSetting === 'claude' ? claudeLaunch(args) : { args, conversation: null };
    editorState.openTerminal(
      launch.args,
      `${AGENT_NAMES[agentSetting]} · ${name}`,
      null,
      agentSetting,
      workspace,
      launch.conversation,
    );
    if (show) onTab('code');
  }

  // A team member (WF-3): on a task, in a new session of its own (the task becomes its); without one, where the project
  // is. It runs on its runtime, as itself: the backend gives it its identity, its memory and the hooks.
  const { bots } = useBots();
  async function startMember(member: Member, taskId: string | null) {
    const bot = botOf(project, bots ?? [], member);
    const kind = runtimeOf(member, bot);
    const task = project.tasks.find((t) => t.id === taskId) ?? null;
    let workspace = project.workspace ?? project.path;
    if (task) {
      const id = await api.createSession(project.id, {
        name: '',
        base: null,
        taskId: task.id,
        agent: null,
        memberId: member.id,
      });
      const created = (await api.projectSessions(project.id)).sessions.find((s) => s.id === id);
      if (created) {
        await actions.setWorkspace(project.id, created.path);
        workspace = created.path;
      }
      if (!task.assignees?.includes(member.id))
        await actions.updateTask(project.id, task.id, {
          ...taskFields(task),
          assignees: [...(task.assignees ?? []), member.id],
        });
    }
    if (!workspace) throw new Error('Choose the project’s folder first.');
    const modes: Record<Member['autonomy'], [unknown, unknown]> = {
      full: ['bypassPermissions', 'full-auto'],
      edits: ['acceptEdits', 'on-request'],
      ask: [claudeMode, codexMode],
    };
    const mode = modes[member.autonomy][kind === 'claude' ? 0 : 1];
    const prompt = task
      ? [
          `${task.title}\n\n${task.description}`.trim(),
          `This is task ${task.id} on the board: claim it first (claim_task).`,
        ].join('\n\n')
      : null;
    const args = [...agentArgs(kind, mode), ...(prompt ? [prompt] : [])];
    const launch = kind === 'claude' ? claudeLaunch(args) : { args, conversation: null };
    const name = workspace.split('/').pop() ?? '';
    editorState.openTerminal(
      launch.args,
      `${bot?.name ?? AGENT_NAMES[kind]} · ${name}`,
      null,
      kind,
      workspace,
      launch.conversation,
      member.id,
    );
    onTab('code');
  }

  // sessions.openOnProjectOpen: a project opened for the first time since AVA started gets its default agent session,
  // on main (or the session it was left on), as in Orca. Not when agents of its were cut off: they may be resumed.
  const openOnStart = own(OPEN_ON_START_KEY, useSettingValue(OPEN_ON_START_KEY)) !== false;
  useEffect(() => {
    if (!active || !openOnStart || !project.path || startedProjects.has(project.id)) return;
    startedProjects.add(project.id);
    if (cutOff().agents.some((a) => a.projectId === project.id)) return;
    if (editorState.tabs.some((t) => t.agent)) return;
    startAgent(project.workspace ?? project.path, false);
    // Once per project and launch.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [active, project.id, project.path]);
  // The agents at work, written down so a crash or a restart can resume them.
  useEffect(() => {
    recordLive(
      project.id,
      editorState.tabs.flatMap((t) =>
        (t.kind === 'terminal' || t.kind === 'chat') && t.agent && isAgentKind(t.agent)
          ? [
              {
                ...(t.kind === 'chat' ? { ui: 'chat' as const, chatId: t.path.slice('chat:'.length) } : {}),
                agent: t.agent,
                workspace: t.workspace ?? null,
                dir: t.dir ?? null,
                title: t.title ?? AGENT_NAMES[t.agent],
                cwd: t.workspace ?? project.path ?? '',
                conversation: t.conversation ?? null,
                started: t.started ?? null,
              },
            ]
          : [],
      ),
    );
  }, [editorState.tabs, project.id, project.path]);

  // Agents cut off by AVA's last stop, resumed here when asked.
  const resumeTemplate = useSettingValue(RESUME_PROMPT_KEY);
  useEffect(() => {
    const resumeQueued = () => {
      const { crashed, stopped, updated } = cutOff();
      for (const a of takeQueued(project.id)) {
        const template =
          typeof resumeTemplate === 'string' && resumeTemplate.trim() ? resumeTemplate : DEFAULT_RESUME_PROMPT;
        const prompt = resumePrompt(template, a, project.name, null, crashed, stopped, updated);
        const mode = a.agent === 'claude' ? claudeMode : codexMode;
        const open = (conversation: string | null) => {
          if (a.ui === 'chat') {
            // The chat comes back with its transcript, and the agent is told what happened as a first message.
            editorState.openChat(a.title, a.agent, a.workspace, conversation, {
              chatId: a.chatId,
              resume: conversation !== null,
              prompt,
            });
            onTab('code');
            return;
          }
          const resumed = resumeArgs(a.agent, mode, prompt, conversation);
          editorState.openTerminal(resumed.args, a.title, a.dir, a.agent, a.workspace, resumed.conversation);
          onTab('code');
        };
        if (a.conversation || a.agent !== 'codex' || !a.started) open(a.conversation ?? null);
        else void api.codexConversation(a.cwd, a.started).then(open, () => open(null));
      }
    };
    resumeQueued();
    return onQueued(resumeQueued);
    // The queue is read when it changes; the settings at that moment.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  const openFile = (path: string, options?: OpenOptions) => {
    editorState.open(path, options);
    onTab('code');
  };
  useOpenFileRequest((path, line) => openFile(path, { pin: true, line }));
  function showExplorer(view: ExplorerView, focus: boolean) {
    setExplorer(true);
    // The Memory tab shows its notes in the explorer's place: the files are on the Code tab.
    if (tab === 'memory') onTab('code');
    setExplorerRequest({ view, focus, at: Date.now() });
  }
  useCommand(
    [
      'toggleExplorer',
      'showFiles',
      'showChanges',
      'search',
      'findInExplorer',
      'revealInExplorer',
      'gitFetch',
      'gitPull',
      'gitPush',
      'gitSync',
      'gitSwitchBranch',
      'gitCommit',
      'runTask',
      'nextView',
      'previousView',
      'view.overview',
      'view.tasks',
      'view.sessions',
      'view.code',
      'view.skills',
      'view.mcp',
      'newTerminal',
      'newBrowser',
      'toggleSessions',
      'togglePanel',
      'newPanelTerminal',
    ],
    (id) => {
      if (id === 'toggleSessions') {
        toggleRail();
        return;
      }
      if (id === 'newPanelTerminal') {
        setPanel(newPanelTerminal);
        onTab('code');
      } else if (id === 'togglePanel') {
        // From another view, ⌃` brings the panel up rather than hiding it.
        setPanel((s) => (s.terminals.length ? { ...s, open: tab === 'code' ? !s.open : true } : newPanelTerminal(s)));
        onTab('code');
      } else if (id === 'newTerminal') {
        editorState.openTerminal();
        onTab('code');
      } else if (id === 'newBrowser') {
        editorState.openBrowser(browserHomePage(), 'New tab');
        onTab('code');
      } else if (id === 'toggleExplorer') setExplorer(!explorer);
      else if (id === 'showFiles') showExplorer('files', false);
      else if (id === 'showChanges' || id === 'gitCommit') showExplorer('changes', false);
      else if (id === 'runTask') showExplorer('run', false);
      else if (id === 'gitFetch') void gitSync('fetch');
      else if (id === 'gitPull') void gitSync('pull');
      else if (id === 'gitPush') void gitSync('push');
      else if (id === 'gitSync') void gitSync('sync');
      else if (id === 'gitSwitchBranch') {
        setExplorer(true);
        setExplorerRequest({ view: 'changes', focus: false, at: Date.now(), branches: true });
      } else if (id === 'revealInExplorer' && editorState.active && isFilePath(editorState.active)) {
        setExplorer(true);
        setExplorerRequest({ view: 'files', focus: false, at: Date.now(), reveal: editorState.active });
      } else if (id === 'search') showExplorer('search', true);
      else if (id === 'findInExplorer') showExplorer('files', true);
      else if (id === 'nextView' || id === 'previousView') {
        const at = shownTabs.findIndex((t) => t.id === tab);
        const step = id === 'nextView' ? 1 : -1;
        onTab(shownTabs[(at + step + shownTabs.length) % shownTabs.length]?.id ?? 'overview');
      } else {
        const view = shownTabs.find((t) => `view.${t.id}` === id);
        if (view) onTab(view.id);
      }
    },
  );
  const repoPaths = [...new Set(project.services.flatMap((s) => (s.repo?.provider === 'github' ? [s.repo.path] : [])))];
  const [repoChoice, setRepoChoice] = useState<string | null>(null);
  const repoPath = repoChoice && repoPaths.includes(repoChoice) ? repoChoice : (repoPaths[0] ?? null);
  const repo = useRepoOverview(repoPath);
  // Once a session per project: its folder's repository becomes its service, with the monorepo's packages.
  const { syncProjectRepo } = actions;
  useEffect(() => {
    if (!project.path || synced.has(`${project.id}:${project.path}`)) return;
    synced.add(`${project.id}:${project.path}`);
    void syncProjectRepo(project.id);
  }, [project.id, project.path, syncProjectRepo]);
  const [editor, setEditor] = useState<string | null>(null);
  useEffect(() => {
    void api.preferredEditor().then(setEditor);
  }, []);
  const [editing, setEditing] = useState(false);

  // A repository is read once, when first seen: its manifest and, for a monorepo, its packages.
  const attempted = useRef(new Set<string>());
  useEffect(() => {
    for (const service of project.services) {
      if (!service.repo || service.inspectedAt !== null || service.parentId !== null) continue;
      if (attempted.current.has(service.id)) continue;
      attempted.current.add(service.id);
      void actions.inspectService(project.id, service.id, true);
    }
  }, [project.services, project.id, actions]);

  return (
    <ActiveProject value={active}>
      <ProjectSettings value={settings}>
        {/* Only the project on screen fills the title bar: the others stay mounted, hidden, for their terminals. */}
        {active && (
          <TitleBarSlot>
            <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 font-medium text-muted">
              <button
                type="button"
                onClick={() => onTab('overview')}
                className="rounded-control flex min-w-0 press items-center gap-2 px-1 py-0.5 text-foreground hover:bg-hover"
              >
                <ProjectLogo project={project} className="size-4 bg-active text-[9px]" />
                <span className="truncate font-semibold">{project.name}</span>
              </button>
              <ChevronRight aria-hidden className="size-3 shrink-0 text-faint" />
              <span className="truncate">{PROJECT_TABS.find((t) => t.id === tab)?.label}</span>
            </nav>
            <div className="ml-auto flex items-center gap-0.5">
              <IconButton
                label={`${explorer ? 'Hide' : 'Show'} ${tab === 'memory' ? 'notes' : 'files'}`}
                aria-pressed={explorer}
                className={explorer ? 'text-foreground' : ''}
                onClick={() => setExplorer(!explorer)}
              >
                {explorer ? <PanelRightClose className="size-4" /> : <PanelRight className="size-4" />}
              </IconButton>
              <IconButton
                label="Project actions"
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  openMenuAt(box.right - 220, box.bottom + 6, [
                    { label: 'Rename project', icon: Pencil, onSelect: () => setEditing(true) },
                    {
                      label: rail ? 'Hide sessions' : 'Show sessions',
                      icon: rail ? PanelLeftClose : PanelLeft,
                      shortcut: commandShortcut('toggleSessions'),
                      onSelect: toggleRail,
                    },
                    'separator',
                    { label: 'Delete project…', icon: Trash2, danger: true, onSelect: onDelete },
                  ]);
                }}
              >
                <Ellipsis className="size-4" />
              </IconButton>
            </div>
          </TitleBarSlot>
        )}

        <div className="flex min-h-0 flex-1">
          {/* The project's sessions live in the sidebar, as creatures: only the project on screen puts them there. */}
          {active && rail && project.path && (
            <SidebarSlot>
              <WorkspaceRail
                agents={
                  new Map(
                    editorState.tabs.flatMap((t) =>
                      t.agent
                        ? [[t.workspace ?? project.path ?? '', isAgentKind(t.agent) ? t.agent : null] as const]
                        : [],
                    ),
                  )
                }
                project={project}
                compact={tab === 'code'}
                onChoose={(path) => void chooseWorkspace(path)}
                onNewSession={() => onTab('sessions')}
                onImport={() => onTab('sessions')}
              />
            </SidebarSlot>
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <SharedBanner project={project} onJoin={onJoinShared} />
            {tab === 'tasks' && (
              <TaskBoard
                project={project}
                actions={actions}
                onOpenSession={(path) => {
                  void chooseWorkspace(path);
                  onTab('code');
                }}
              />
            )}
            {tab === 'releases' && <ReleasesView project={project} actions={actions} />}
            {tab === 'railway' && <RailwayView project={project} />}
            {tab === 'sessions' && <SessionsView project={project} actions={actions} />}
            {tab === 'team' && <TeamView project={project} actions={actions} onStart={startMember} />}
            {tab === 'room' && (
              <Suspense fallback={<div className="flex-1" />}>
                <RoomView
                  project={project}
                  visible={active}
                  onOpenTeam={() => onTab('team')}
                  onOpenSession={() => onTab('sessions')}
                />
              </Suspense>
            )}
            {(tab === 'code' || editorState.tabs.length > 0 || panel.terminals.length > 0) && (
              <CodeView
                project={project}
                editor={editorState}
                visible={active && tab === 'code'}
                panel={panel}
                onPanel={setPanel}
              />
            )}
            {tab === 'skills' && <SkillsView project={project} actions={actions} />}
            {tab === 'mcp' && <McpView project={project} actions={actions} />}
            {tab === 'memory' && <MemoryView project={project} showNotes={explorer} />}

            <div
              ref={overviewScroller}
              className={`flex-1 overflow-y-auto ${tab === 'overview' ? 'animate-enter' : 'hidden'}`}
            >
              <ProjectBanner
                project={project}
                onChange={(banner) => void actions.setProjectBanner(project.id, banner)}
              />
              <div className="@container mx-auto flex max-w-6xl flex-col gap-8 px-10 pb-12">
                <div className="flex flex-col gap-3">
                  <ProjectLogo
                    project={project}
                    loading={actions.loadingIcons.has(project.id)}
                    className="-mt-8 size-16 bg-panel p-[5px] text-2xl"
                  />
                  <div className="flex flex-wrap items-center gap-3">
                    {editing ? (
                      <ProjectNameEditor project={project} actions={actions} onDone={() => setEditing(false)} />
                    ) : (
                      <h1 className="text-2xl font-semibold tracking-[-0.02em] text-balance">{project.name}</h1>
                    )}
                    {project.path && (
                      <div className="ml-auto flex items-center gap-1.5">
                        <Button onClick={() => void api.openInEditor(project.id, '')}>
                          <Code2 className="size-3.5" /> {editor ? `Open in ${editor}` : 'Open folder'}
                        </Button>
                        <IconButton label="Open in Terminal" onClick={() => void api.openInTerminal(project.id, '')}>
                          <SquareTerminal className="size-4" />
                        </IconButton>
                      </div>
                    )}
                  </div>
                  {repo.overview?.description && (
                    <p className="text-[15px] text-pretty text-muted">{repo.overview.description}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                    <WebsiteField key={project.website} project={project} actions={actions} />
                    <FolderField project={project} actions={actions} />
                  </div>
                  {repoPaths.length > 1 && (
                    <Tabs
                      label="Repository"
                      value={repoPath ?? ''}
                      options={repoPaths.map((p) => ({ id: p, label: p }))}
                      onChange={setRepoChoice}
                      className="self-start"
                    />
                  )}
                  {repo.overview && (
                    <RepoStats
                      repo={repo.overview}
                      state={repo}
                      onBrowse={(url, title) => {
                        editorState.openBrowser(url, title);
                        onTab('code');
                      }}
                    />
                  )}
                  {repo.overview && <Topics topics={repo.overview.topics} />}
                  {repo.error && !repo.overview && <p className="text-xs text-muted">GitHub: {repo.error}</p>}
                </div>

                <div className="grid items-start gap-6 @3xl:grid-cols-[minmax(0,1fr)_300px]">
                  <div className="flex min-w-0 flex-col gap-8">
                    <section className="flex flex-col gap-3">
                      <div className="flex h-7 items-center gap-2">
                        <h2 className="font-medium">Services</h2>
                        <span className="text-muted tabular-nums">{services.length}</span>
                        <div className="ml-auto flex gap-2">
                          <Button onClick={() => setPicking(true)}>
                            <GitHubMark className="size-3.5" /> From GitHub
                          </Button>
                          {!adding && (
                            <Button onClick={() => setAdding(true)}>
                              <Plus className="size-3.5" /> Add service
                            </Button>
                          )}
                        </div>
                      </div>

                      {services.length > 0 || adding ? (
                        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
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
                        <p className="max-w-[65ch] text-muted">
                          No services yet. A service is one part of the project, like an API, a web app or a worker, and
                          can be linked to its GitHub or GitLab repository.
                        </p>
                      )}
                    </section>
                    {repo.overview?.readmeHtml ? (
                      <section className="flex flex-col gap-2">
                        <h2 className="flex items-center gap-1.5 text-xs font-medium text-muted">
                          <BookOpen className="size-3.5" /> {repo.overview.readmePath ?? 'README'}
                        </h2>
                        <div className="rounded-xl border border-border px-7 py-6">
                          <Readme repo={repo.overview} />
                        </div>
                      </section>
                    ) : (
                      <MarkdownEditor
                        label="Project description"
                        placeholder="Add a description…"
                        value={project.description}
                        onSave={(description) => void actions.updateProject(project.id, project.name, description)}
                      />
                    )}
                  </div>

                  {repoPath && (
                    <aside
                      ref={overviewAside}
                      style={{ top: asideTop }}
                      className="flex min-w-0 flex-col gap-3 @3xl:sticky"
                    >
                      <TimeCard project={project} />
                      {repo.overview ? (
                        <>
                          <RepoNumbers repo={repo.overview} />
                          <Activity repo={repo.overview} />
                          <Releases repo={repo.overview} />
                          <Languages repo={repo.overview} />
                          <Contributors repo={repo.overview} />
                          <Commits repo={repo.overview} />
                        </>
                      ) : (
                        repo.loading && <AsideSkeleton />
                      )}
                    </aside>
                  )}
                </div>
              </div>
            </div>
          </div>
          {/* The Memory tab has its own right panel, the notes, in the explorer's place: the files wait hidden. */}
          {explorer && tab !== 'room' && (
            <div className={tab === 'memory' ? 'hidden' : 'contents'}>
              <FileExplorer
                key={project.workspace ?? 'project'}
                project={project}
                actions={actions}
                request={explorerRequest}
                openFiles={openFiles}
                activeFile={
                  tab === 'code' && editorState.active && isFilePath(editorState.active) ? editorState.active : null
                }
                onOpenFile={openFile}
                onTerminal={(command, title, dir) => {
                  editorState.openTerminal(command, title, dir ?? null);
                  onTab('code');
                }}
                onBrowser={(url, title) => {
                  editorState.openBrowser(url, title);
                  onTab('code');
                }}
                onDocker={() => {
                  editorState.openDocker();
                  onTab('code');
                }}
                onOpenChanges={(path, staged) => {
                  editorState.openChanges(path, staged);
                  onTab('code');
                }}
              />
            </div>
          )}
        </div>

        {picking && (
          <RepoPicker
            connected={Boolean(github.account)}
            linkedUrls={new Set(project.services.flatMap((s) => (s.repo ? [s.repo.url] : [])))}
            onAdd={(services) => actions.addServices(project.id, services)}
            onClose={() => setPicking(false)}
            onOpenSettings={onOpenSettings}
          />
        )}
      </ProjectSettings>
    </ActiveProject>
  );
}

function ProjectNameEditor({ project, actions, onDone }: Props & { onDone: () => void }) {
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
        className="h-10 flex-1 text-xl font-semibold tracking-[-0.02em]"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Button variant="ghost" className="h-10" onClick={onDone}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" className="h-10" disabled={name.trim() === ''}>
        Save
      </Button>
    </form>
  );
}

/** Whether the file explorer shows, remembered across projects and launches. */
function useExplorerOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => localStorage.getItem('ava.explorer') !== 'closed');
  return [
    open,
    (next) => {
      setOpen(next);
      localStorage.setItem('ava.explorer', next ? 'open' : 'closed');
    },
  ];
}

/** The aside while GitHub answers: the shapes of its cards. */
function AsideSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-label="Reading the repository on GitHub">
      <div className="grid grid-cols-2 gap-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-[68px] rounded-xl" />
        ))}
      </div>
      {[120, 96, 72].map((h) => (
        <div key={h} style={{ height: h }} className="skeleton rounded-xl" />
      ))}
    </div>
  );
}

function isAgentKind(value: string): value is AgentKind {
  return value in AGENT_NAMES;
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
