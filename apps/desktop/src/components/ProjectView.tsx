import {
  CaretRightIcon,
  type IconProps,
  DotsThreeIcon,
  PencilSimpleIcon,
  PlusIcon,
  SidebarSimpleIcon,
  TrashIcon,
} from '@getnothing/icons';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';

import { useAgentInterface } from '@/lib/agentInterface';
import {
  AGENT_NAMES,
  type AgentKind,
  type Member,
  type Project,
  type ScmAction,
  api,
  errorMessage,
  logFailure,
} from '@/lib/api';
import { AUTOFETCH_KEY, ProjectSettings, useSettingValue } from '@/lib/appearance';
import { setBranchStatus } from '@/lib/branchStatus';
import { browserHomePage } from '@/lib/browserNav';
import {
  ActiveProject,
  type CommandId,
  commandShortcut,
  useCommand,
  useOpenFileRequest,
  VIEW_SLOTS,
} from '@/lib/commands';
import {
  debugState,
  restartDebugging,
  showConsole,
  startDebugging,
  step,
  stopDebugging,
  subscribeDebug,
} from '@/lib/debug';
import { editBreakpointAtCursor, toggleBreakpointAtCursor } from '@/lib/debugEditor';
import { type Ask, onAsks, takeAsks } from '@/lib/design/asks';
import { onServerRuns, takeServerLogs, takeServerRuns } from '@/lib/design/serverRuns';
import type { ServerRun } from '@/lib/design/types';
import { watchFolder } from '@/lib/folderWatch';
import { type Handover, onHandovers, takeHandovers } from '@/lib/limits';
import { type MemberRun, onRuns, ORCHESTRATOR, takeRuns } from '@/lib/memberRuns';
import { notify } from '@/lib/notify';
import { reportActivity } from '@/lib/presence';
import { useProjectRequest } from '@/lib/projectRequest';
import {
  type CutOff,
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
import { seen, setSound, SOUND_KEY } from '@/lib/sessionActivity';
import {
  AGENT_KEY,
  agentArgs,
  CLAUDE_PERMISSIONS_KEY,
  CODEX_APPROVAL_KEY,
  modeFor,
  sessionAgent,
} from '@/lib/sessionAgent';
import { sprintsOn } from '@/lib/sprints';
import { taskFields } from '@/lib/tasks';
import { debugTestAtCursor } from '@/lib/testDebug';
import { runTests, runTestsInEditor, setTestsRoot } from '@/lib/testing';
import { useTimeTracking } from '@/lib/timeTracking';
import { reportUnsaved } from '@/lib/unsaved';
import { dirty, isFilePath, type OpenOptions, useEditor } from '@/lib/useEditor';
import type { ProjectActions } from '@/lib/useProjects';
import { stepIndex } from '@/lib/viewLayout';
import { botOf, DEFAULT_RUNTIME_KEY, defaultRuntime, runtimeOf, useBots } from '@/lib/workforce';

import { AutomationsView } from './AutomationsView';
import { CloudflareView } from './cloudflare/CloudflareView';
import { CodeView } from './CodeView';
import { defaultConfiguration } from './DebugPanel';
import { DesignView } from './design/DesignView';
import { DockerDashboard } from './DockerMonitor';
import { ErrorBoundary } from './ErrorBoundary';
import { type ExplorerRequest, type ExplorerView, FileExplorer } from './FileExplorer';
import { InboxView } from './InboxView';
import { McpView } from './McpView';
import { MemoryView } from './MemoryView';
import { useOverlay } from './Overlay';
import { ProjectOverviewTabs } from './pages/ProjectPages';
import { ProjectLogo } from './ProjectLogo';
import { PROJECT_TABS, type ProjectTab, SKILLS_PARTS, TEAM_PARTS, usePart, useProjectViews } from './projectTabs';
import { RailwayView } from './RailwayView';
import { ReleasesView } from './ReleasesView';
import { RenameDialog } from './RenameProject';
import { SessionNudge } from './SessionNudge';
import { SessionPanelHost } from './SessionPanel';
import { useSessionTools } from './SessionsView';
import { SharedBanner } from './SharedBanner';
import { SidebarSlot } from './SidebarSlot';
import { SkillsView } from './SkillsView';
import { SprintView } from './SprintView';
import { Tabs } from './Tabs';
import { TaskBoard } from './TaskBoard';
import { TeamView } from './team/TeamView';
import { type PanelState, loadPanel, newPanelTerminal, savePanel } from './TerminalPanel';
import { TitleBarSlot } from './TitleBar';
import { IconButton } from './ui';
import { WorkspaceRail } from './WorkspaceRail';

type Props = { project: Project; actions: ProjectActions };
const synced = new Set<string>();

export type { ProjectTab } from './projectTabs';
type ViewProps = Props & {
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

// The 3D room is heavy: its own chunk, loaded when Team first shows it.
const RoomView = lazy(() => import('./room/RoomView').then((m) => ({ default: m.RoomView })));

export function ProjectView({
  project,
  actions,
  onOpenSettings,
  tab,
  onTab,
  onDelete,
  active,
  onJoinShared,
}: ViewProps) {
  // The views the sidebar lists, in the user's order: ⌃1…⌃9 and ⌘⇧] / ⌘⇧[ go through them.
  const shownTabs = useProjectViews(project).filter((t) => t.shown);
  // Sprints turned off (here or by a teammate) while their view was open: the board instead.
  const sprintsOff = !sprintsOn(project);
  useEffect(() => {
    if (tab === 'sprint' && sprintsOff) onTab('tasks');
  }, [tab, sprintsOff, onTab]);
  const [explorer, setExplorer] = useExplorerOpen();
  // Team holds the members and the room, switched in the title bar; the room's "Open in Team" picks a member.
  const [teamPart, setTeamPart] = usePart('team');
  const [teamFocus, setTeamFocus] = useState<string | null>(null);
  const room = tab === 'team' && teamPart === 'room';
  // The project's Inbox: Home's, for this project alone.
  const onlyProject = useMemo(() => [project], [project]);
  // Skills & MCP: the agents' skills and the project's MCP servers, the same way.
  const [skillsPart, setSkillsPart] = usePart('skills');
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
    const timer = window.setTimeout(() => void saveAll(true), delay);
    return () => window.clearTimeout(timer);
  }, [autoSave, autoSaveDelay, editorBuffers, unsaved, saveAll]);
  useEffect(() => {
    if (autoSave !== 'onFocusChange') return;
    const blur = () => void saveAll();
    window.addEventListener('blur', blur);
    return () => window.removeEventListener('blur', blur);
  }, [autoSave, saveAll]);
  const [explorerRequest, setExplorerRequest] = useState<ExplorerRequest | null>(null);
  const [newTaskRequest, setNewTaskRequest] = useState(false);
  // settings.json's explorer.side: the files on the right (default) or the left, on every tab.
  const explorerSide = useSettingValue('explorer.side') === 'left' ? 'left' : 'right';
  // The sessions on the left of the Code tab.
  const [rail, setRail] = useState(() => localStorage.getItem('ava.rail') !== 'hidden');
  function toggleRail() {
    localStorage.setItem('ava.rail', rail ? 'hidden' : 'shown');
    setRail(!rail);
  }
  // A new session, worktrees to bring in, merged sessions to remove: from the sidebar, the palette and the menu.
  const sessionTools = useSessionTools(project);
  useEffect(() => {
    reportActivity({
      view: PROJECT_TABS.find((t) => t.id === tab)?.label ?? null,
      session: project.workspace ? (project.workspace.split('/').pop() ?? null) : null,
    });
  }, [tab, project.workspace]);
  // The session on screen is seen: its bell goes (a question waiting for an answer stays).
  const onScreen = project.workspace ?? project.path;
  useEffect(() => {
    if (active && onScreen) seen(onScreen);
  }, [active, onScreen]);
  async function chooseWorkspace(path: string | null) {
    // Choosing where one already is brings its agent back, as on main (the project's folder) as in a session.
    if (path === project.workspace) {
      const here = path ?? project.path;
      if (here) {
        seen(here);
        startAgent(here);
      }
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
    const fetch = () => void api.gitFetch(project.id).catch(logFailure('Git autofetch failed'));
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
  // In a multi-repo session, the repository in focus.
  const groupFocus = project.sessionGroups?.find((g) => g.path === project.workspace)?.focus ?? null;
  useEffect(() => {
    if (!active || !project.path) return undefined;
    let live = true;
    void api.scmStatus(project.id).then(
      (scm) =>
        live &&
        setBranchStatus(
          scm && { branch: scm.branch, upstream: scm.upstream, ahead: scm.ahead, behind: scm.behind, repo: scm.repo },
        ),
      () => live && setBranchStatus(null),
    );
    return () => {
      live = false;
    };
  }, [active, project.id, project.path, project.workspace, project.repoFocus, groupFocus, gitRead]);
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
    const args = agentArgs(agentSetting, modeFor(agentSetting, claudeMode, codexMode));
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
  // `background`: asked by an agent (start_member, or a task the orchestrator gave): the user stays where they are.
  const { bots } = useBots();
  const runtimeDefault = defaultRuntime(project, useSettingValue(DEFAULT_RUNTIME_KEY));
  async function startMember(member: Member, taskId: string | null, background = false, by: string | null = null) {
    const bot = botOf(project, bots ?? [], member);
    const kind = runtimeOf(member, bot, runtimeDefault);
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
        if (!background) await actions.setWorkspace(project.id, created.path);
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
    // OpenCode and Kilo: everything approved (`--auto`) for full autonomy only, else as their own config says.
    const [claude, codex] = modes[member.autonomy];
    const mode = modeFor(kind, claude, codex, member.autonomy === 'full' ? 'full-auto' : null);
    // Started by an agent with no task: told where its work is, not left waiting at an empty prompt.
    let prompt: string | null = null;
    if (task)
      prompt = [
        `${task.title}\n\n${task.description}`.trim(),
        `This is task ${task.id} on the board: claim it first (claim_task).`,
      ].join('\n\n');
    else if (background)
      prompt = `${by ?? 'An agent'} started you. Read your messages (get_messages) and do what they ask; report with send_message.`;
    const args = [...agentArgs(kind, mode), ...(prompt ? [prompt] : [])];
    const launch = kind === 'claude' ? claudeLaunch(args) : { args, conversation: null };
    const name = workspace.split('/').pop() ?? '';
    // Its folder said outright: started in the background, the project's current folder is not its session.
    editorState.openTerminal(
      launch.args,
      `${bot?.name ?? AGENT_NAMES[kind]} · ${name}`,
      workspace,
      kind,
      workspace,
      launch.conversation,
      member.id,
    );
    if (!background) onTab('code');
  }

  /**
   * A delegation's child asked to work in a terminal (delegations.rs): its agent in its worktree, its brief as the
   * first prompt, in the background. `stop` closes it.
   */
  function startChild(child: NonNullable<MemberRun['delegation']>, stop: boolean) {
    if (stop) {
      for (const t of editorState.tabs) if (t.agent && t.workspace === child.workspace) editorState.close(t.path);
      return;
    }
    const kind = child.agent;
    const mode = child.access === 'full' ? ['bypassPermissions', 'full-auto'] : ['acceptEdits', 'on-request'];
    const args = [
      ...agentArgs(kind, mode[kind === 'claude' ? 0 : 1]),
      ...(child.model ? ['--model', child.model] : []),
      child.prompt,
    ];
    const launch = kind === 'claude' ? claudeLaunch(args) : { args, conversation: null };
    editorState.openTerminal(
      launch.args,
      `${AGENT_NAMES[kind]} · ${child.title}`,
      child.workspace,
      kind,
      child.workspace,
      launch.conversation,
    );
  }

  /** Closes a member's terminals: its agents stop. */
  function stopMember(memberId: string) {
    for (const t of editorState.tabs) if (t.member === memberId) editorState.close(t.path);
  }

  // Members an agent starts or stops (lib/memberRuns.ts), done here: the terminals are this view's.
  const runRef = useRef<(run: MemberRun) => Promise<void>>(async () => {});
  runRef.current = async (run) => {
    if (run.delegation) {
      startChild(run.delegation, run.action === 'stop');
      return;
    }
    const member = project.team?.members.find((m) => m.id === run.memberId);
    if (!member) return;
    if (run.action !== 'start') stopMember(member.id);
    if (run.action === 'stop') return;
    if (run.unlessRunning && editorState.tabs.some((t) => t.member === member.id)) return;
    await startMember(member, run.taskId, true, run.by);
  };
  useEffect(() => {
    const drain = () => {
      for (const run of takeRuns(project.id))
        void runRef.current(run).catch(logFailure(`${run.by} could not start a member`));
    };
    drain();
    return onRuns(drain);
  }, [project.id]);

  // Work handed over after a usage limit (lib/limits.ts): a new agent tab in the same folder, on the account picked.
  const handoverRef = useRef<(h: Handover) => Promise<void>>(async () => {});
  handoverRef.current = async (h) => {
    // The new tab goes with its session: that session comes on screen first.
    const workspace = h.folder === project.path ? null : h.folder;
    if ((project.workspace ?? null) !== workspace) await actions.setWorkspace(project.id, workspace);
    // OpenCode and Kilo ask by their own config: neither permission setting is theirs.
    const mode = modeFor(h.agent, claudeMode, codexMode);
    const args = [...agentArgs(h.agent, mode), ...(h.model ? ['--model', h.model] : []), h.prompt];
    const launch = h.agent === 'claude' ? claudeLaunch(args) : { args, conversation: null };
    const name = h.folder.split('/').pop() ?? '';
    editorState.openTerminal(
      launch.args,
      `${h.title} · ${name}`,
      h.folder,
      h.agent,
      h.folder,
      launch.conversation,
      null,
      h.account,
    );
    onTab('code');
  };
  useEffect(() => {
    const drain = () => {
      for (const h of takeHandovers(project.id))
        void handoverRef.current(h).catch(logFailure('Couldn’t open the agent that takes over'));
    };
    drain();
    return onHandovers(drain);
  }, [project.id]);

  // The design server's terminal (lib/design/serverRuns.ts): in the folder it serves, said outright so a session
  // switch in between changes nothing; the user stays where they are.
  const serverRunRef = useRef<(run: ServerRun) => void>(() => {});
  serverRunRef.current = (run) => {
    const dir = run.dir ? `${run.folder}/${run.dir}` : run.folder;
    editorState.openTerminal(['sh', '-c', run.command], 'Dev server', dir, null, run.folder, null, null, null, true);
  };
  // "Logs" in the Design view's server bar: the server's terminal tab, in the Code tab.
  const serverLogRef = useRef<(folder: string) => void>(() => {});
  serverLogRef.current = (folder) => {
    const tab = editorState.tabs.find((t) => t.kind === 'terminal' && t.designServer && t.workspace === folder);
    if (!tab) {
      notify.info('The dev server’s terminal is closed');
      return;
    }
    editorState.setActive(tab.path);
    onTab('code');
  };
  // An agent asked from the canvas (lib/design/asks.ts): the session's agent with the prompt, in the Code tab.
  const askRef = useRef<(ask: Ask) => void>(() => {});
  askRef.current = (ask) => {
    const kind = agentSetting === 'none' ? 'claude' : agentSetting;
    const args = [...agentArgs(kind, kind === 'claude' ? claudeMode : codexMode), ask.prompt];
    const launch = kind === 'claude' ? claudeLaunch(args) : { args, conversation: null };
    editorState.openTerminal(
      launch.args,
      `${AGENT_NAMES[kind]} · ${ask.title}`,
      ask.folder,
      kind,
      ask.folder,
      launch.conversation,
    );
    onTab('code');
  };
  useEffect(() => {
    const drain = () => {
      for (const run of takeServerRuns(project.id)) serverRunRef.current(run);
      for (const folder of takeServerLogs(project.id)) serverLogRef.current(folder);
      for (const ask of takeAsks(project.id)) askRef.current(ask);
    };
    drain();
    const offRuns = onServerRuns(drain);
    const offAsks = onAsks(drain);
    return () => {
      offRuns();
      offAsks();
    };
  }, [project.id]);

  // The agents at work, written down so a crash or a restart can resume them.
  useEffect(() => {
    recordLive(
      project.id,
      editorState.tabs.flatMap((t) =>
        (t.kind === 'terminal' || t.kind === 'chat') && t.agent && isAgentKind(t.agent) && t.member !== ORCHESTRATOR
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
  const tabsRef = useRef(editorState.tabs);
  tabsRef.current = editorState.tabs;
  useEffect(() => {
    /**
     * Its usage limit reset and its terminal or chat is gone: the conversation goes on in a new tab of its
     * session, without leaving the view on screen. With no conversation to resume, a new one is told what was done, as a handover is.
     */
    const resumeLimited = async (a: CutOff, limit: NonNullable<CutOff['limit']>, conversation: string | null) => {
      const prompt = conversation ? limit.prompt : await api.limitHandover(project.id, a.cwd, null, a.agent);
      if (a.ui === 'chat') {
        // A tab still there keeps its ended agent: the conversation goes on in another.
        const shown = tabsRef.current.some((t) => t.path === `chat:${a.chatId}`);
        editorState.openChat(a.title, a.agent, a.workspace, conversation, {
          chatId: shown ? undefined : a.chatId,
          resume: conversation !== null,
          prompt,
        });
        return;
      }
      const launch = resumeArgs(a.agent, a.agent === 'claude' ? claudeMode : codexMode, prompt, conversation);
      editorState.openTerminal(
        launch.args,
        a.title,
        a.dir,
        a.agent,
        a.workspace,
        launch.conversation,
        limit.member,
        limit.account,
      );
    };
    const resumeQueued = () => {
      const { crashed, stopped, updated } = cutOff();
      for (const a of takeQueued(project.id)) {
        const template =
          typeof resumeTemplate === 'string' && resumeTemplate.trim() ? resumeTemplate : DEFAULT_RESUME_PROMPT;
        const prompt = a.limit?.prompt ?? resumePrompt(template, a, project.name, null, crashed, stopped, updated);
        const mode = a.agent === 'claude' ? claudeMode : codexMode;
        const open = (conversation: string | null) => {
          if (a.limit) {
            void resumeLimited(a, a.limit, conversation).catch(logFailure('Couldn’t resume after the usage limit'));
            return;
          }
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
  // Test reports write absolute paths: read from the folder the explorer shows.
  useEffect(
    () => setTestsRoot(project.id, project.workspace ?? project.path ?? null),
    [project.id, project.workspace, project.path],
  );
  const activeFile = editorState.active && isFilePath(editorState.active) ? editorState.active : null;
  function runDebugCommand(id: CommandId) {
    if (id === 'showDebug') showExplorer('debug', false);
    else if (id === 'debug.start') {
      showExplorer('debug', false);
      void defaultConfiguration(project.id, activeFile).then(({ config }) => {
        if (config) void startDebugging(project.id, config, activeFile);
        else notify.info('Nothing to debug', 'Add a .vscode/launch.json, or open a file AVA can debug.');
      });
    } else if (id === 'debug.continue') void step('continue');
    else if (id === 'debug.stepOver') void step('next');
    else if (id === 'debug.stepInto') void step('stepIn');
    else if (id === 'debug.stepOut') void step('stepOut');
    else if (id === 'debug.pause') void step('pause');
    else if (id === 'debug.stop') void stopDebugging();
    else if (id === 'debug.restart') void restartDebugging();
    else if (id === 'debug.toggleBreakpoint') toggleBreakpointAtCursor(project.id);
    else if (id === 'debug.editBreakpoint') editBreakpointAtCursor();
    else if (id === 'debug.console') {
      showConsole(!debugState().consoleOpen);
      onTab('code');
    }
  }
  // Where the program stopped (or the frame picked) opens in the editor.
  const openRef = useRef(openFile);
  openRef.current = openFile;
  // A library's or Node's own source, outside the project: read only.
  const openOutsideRef = useRef((_file: string) => {});
  openOutsideRef.current = (file) => {
    editorState.openOutside(file, null);
    onTab('code');
  };
  useEffect(() => {
    let last = debugState().location;
    let lastOutside = debugState().outside;
    return subscribeDebug(() => {
      const s = debugState();
      const mine = s.projectId === project.id;
      if (s.outside !== lastOutside) {
        lastOutside = s.outside;
        if (s.outside && mine) openOutsideRef.current(s.outside.file);
      }
      if (s.location === last) return;
      last = s.location;
      if (s.location && mine) openRef.current(s.location.path, { pin: true, line: s.location.line });
    });
  }, [project.id]);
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
      'fileTimeline',
      'gitGraph',
      'runTask',
      'nextView',
      'previousView',
      ...VIEW_SLOTS,
      'view.overview',
      'view.tasks',
      'newTask',
      'view.sessions',
      'newSession',
      'importSessions',
      'removeMergedSessions',
      'view.team',
      'view.room',
      'view.code',
      'view.design',
      'view.skills',
      'view.mcp',
      'newTerminal',
      'newBrowser',
      'toggleSessions',
      'togglePanel',
      'newPanelTerminal',
      'showProblems',
      'showTests',
      'testRunAll',
      'testRerunFailed',
      'testRunFile',
      'testRunAtCursor',
      'testDebugAtCursor',
      'showDebug',
      'debug.start',
      'debug.continue',
      'debug.stop',
      'debug.restart',
      'debug.stepOver',
      'debug.stepInto',
      'debug.stepOut',
      'debug.pause',
      'debug.toggleBreakpoint',
      'debug.editBreakpoint',
      'debug.console',
    ],
    (id) => {
      if (id.startsWith('debug.') || id === 'showDebug') {
        runDebugCommand(id);
        return;
      }
      if (id === 'showProblems') {
        showExplorer('problems', false);
        return;
      }
      if (id === 'showTests') {
        showExplorer('tests', false);
        return;
      }
      if (id === 'testRunAll' || id === 'testRerunFailed') {
        void runTests(project.id, id === 'testRunAll' ? 'all' : 'failed');
        return;
      }
      if (id === 'testRunFile' || id === 'testRunAtCursor') {
        void runTestsInEditor(project.id, id === 'testRunFile' ? 'file' : 'cursor');
        return;
      }
      if (id === 'testDebugAtCursor') {
        void debugTestAtCursor(project.id);
        return;
      }
      if (id === 'toggleSessions') {
        toggleRail();
        return;
      }
      // The Sessions tab is gone: its key shows the sessions in the sidebar.
      if (id === 'view.sessions') {
        if (!rail) toggleRail();
        return;
      }
      if (id === 'newTask') {
        onTab('tasks');
        setNewTaskRequest(true);
        return;
      }
      if (id === 'newSession') {
        sessionTools.newSession();
        return;
      }
      if (id === 'importSessions') {
        sessionTools.bringIn();
        return;
      }
      if (id === 'removeMergedSessions') {
        sessionTools.removeMerged();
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
      else if (id === 'fileTimeline' || id === 'gitGraph') {
        setExplorer(true);
        if (tab === 'memory') onTab('code');
        setExplorerRequest(
          id === 'gitGraph'
            ? { view: 'changes', focus: false, at: Date.now(), graph: true }
            : { view: 'files', focus: false, at: Date.now(), timeline: true },
        );
      } else if (id === 'gitFetch') void gitSync('fetch');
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
      else if (id === 'view.skills' || id === 'view.mcp') {
        setSkillsPart(id === 'view.mcp' ? 'mcp' : 'skills');
        onTab('skills');
      } else if (id === 'view.room' || id === 'view.team') {
        setTeamPart(id === 'view.room' ? 'room' : 'members');
        onTab('team');
      } else if (id === 'nextView' || id === 'previousView') {
        const at = shownTabs.findIndex((t) => t.id === tab);
        const step = id === 'nextView' ? 1 : -1;
        const to = stepIndex(at, step, shownTabs.length);
        onTab(shownTabs[to]?.id ?? 'overview');
      } else {
        const slot = (VIEW_SLOTS as readonly string[]).indexOf(id);
        const view = slot === -1 ? undefined : shownTabs[slot];
        if (view) onTab(view.id);
        // The old named commands, still bound by some keybindings.json.
        else if (id === 'view.overview') onTab('overview');
        else if (id === 'view.tasks') onTab('tasks');
        else if (id === 'view.code') onTab('code');
        else if (id === 'view.design') onTab('design');
      }
    },
  );
  // Once a session per project: its folder's repository becomes its service, with the monorepo's packages.
  const { syncProjectRepo } = actions;
  useEffect(() => {
    if (!project.path || synced.has(`${project.id}:${project.path}`)) return;
    synced.add(`${project.id}:${project.path}`);
    void syncProjectRepo(project.id);
  }, [project.id, project.path, syncProjectRepo]);
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // In place on the overview; anywhere else, a small dialog, so the rename is always seen.
  const rename = () => (tab === 'overview' ? setEditing(true) : setRenaming(true));
  const [renameAsked, takeRename] = useProjectRequest(project.id, 'rename');
  useEffect(() => {
    if (!renameAsked || !active) return;
    takeRename();
    if (tab === 'overview') setEditing(true);
    else setRenaming(true);
  }, [renameAsked, active, tab, takeRename]);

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

  // The right panel's toggle and the project's menu: in the title bar, or in the Code tab's own tab strip, which takes
  // the title bar's place.
  const viewTools = (
    <>
      {tab !== 'design' && tab !== 'inbox' && (
        <IconButton
          label={`${explorer ? 'Hide' : 'Show'} ${tab === 'memory' ? 'notes' : 'files'}`}
          aria-pressed={explorer}
          className={explorer ? 'text-foreground' : ''}
          onClick={() => setExplorer(!explorer)}
        >
          <ExplorerIcon side={explorerSide} open={explorer} />
        </IconButton>
      )}
      <IconButton
        label="Project actions"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          openMenuAt(box.right - 220, box.bottom + 6, [
            { label: 'Rename…', icon: PencilSimpleIcon, onSelect: rename },
            ...(project.path ? [{ label: 'New session…', icon: PlusIcon, onSelect: sessionTools.newSession }] : []),
            {
              label: rail ? 'Hide sessions' : 'Show sessions',
              icon: rail ? SidebarOpenIcon : SidebarSimpleIcon,
              shortcut: commandShortcut('toggleSessions'),
              onSelect: toggleRail,
            },
            'separator',
            { label: 'Delete project…', icon: TrashIcon, danger: true, onSelect: onDelete },
          ]);
        }}
      >
        <DotsThreeIcon className="size-4" />
      </IconButton>
    </>
  );

  return (
    <ActiveProject value={active}>
      <ProjectSettings value={settings}>
        {/* Only the project on screen fills the title bar: the others stay mounted, hidden, for their terminals. */}
        {active && tab !== 'code' && (
          <TitleBarSlot>
            <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 font-medium text-muted">
              <button
                type="button"
                onClick={() => onTab('overview')}
                className="flex min-w-0 press items-center gap-2 rounded-control px-1 py-0.5 text-foreground hover:bg-hover"
              >
                <ProjectLogo project={project} className="size-4 bg-active text-[9px]" />
                <span className="truncate font-semibold">{project.name}</span>
              </button>
              <CaretRightIcon aria-hidden className="size-3 shrink-0 text-faint" />
              <span className="truncate">{PROJECT_TABS.find((t) => t.id === tab)?.label}</span>
            </nav>
            {tab === 'team' && (
              <Tabs label="Team" value={teamPart} options={TEAM_PARTS} onChange={setTeamPart} className="ml-1" />
            )}
            {tab === 'skills' && (
              <Tabs
                label="Skills & MCP"
                value={skillsPart}
                options={SKILLS_PARTS}
                onChange={setSkillsPart}
                className="ml-1"
              />
            )}
            {/* Last, whatever the view adds to the bar after it (the board's tools). */}
            <div className="order-last ml-auto flex items-center gap-0.5">{viewTools}</div>
          </TitleBarSlot>
        )}

        <div className="flex min-h-0 flex-1">
          {/* The project's sessions live in the sidebar, as agent marks: only the project on screen puts them there. */}
          {active && rail && project.path && (
            <SidebarSlot>
              <ErrorBoundary label="The sessions" compact>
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
                  onChoose={(path) => void chooseWorkspace(path)}
                  onNewSession={sessionTools.newSession}
                  onImport={sessionTools.bringIn}
                  onMove={sessionTools.moveIntoAva}
                  onRemoveMerged={sessionTools.removeMerged}
                  onForgetMissing={sessionTools.forgetMissing}
                />
              </ErrorBoundary>
            </SidebarSlot>
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <SharedBanner project={project} onJoin={onJoinShared} />
            {active && tab === 'tasks' && (
              <ErrorBoundary label="The tasks">
                <TaskBoard
                  project={project}
                  actions={actions}
                  newTaskRequest={newTaskRequest}
                  onNewTaskTaken={() => setNewTaskRequest(false)}
                  onOpenSession={(path) => {
                    void chooseWorkspace(path);
                    onTab('code');
                  }}
                />
              </ErrorBoundary>
            )}
            {active && tab === 'sprint' && sprintsOn(project) && (
              <ErrorBoundary label="The sprint">
                <SprintView project={project} />
              </ErrorBoundary>
            )}
            {active && tab === 'releases' && (
              <ErrorBoundary label="The releases">
                <ReleasesView project={project} actions={actions} />
              </ErrorBoundary>
            )}
            {active && tab === 'railway' && (
              <ErrorBoundary label="Railway">
                <RailwayView project={project} />
              </ErrorBoundary>
            )}
            {active && tab === 'cloudflare' && (
              <ErrorBoundary label="Cloudflare">
                <CloudflareView project={project} />
              </ErrorBoundary>
            )}
            {active && tab === 'docker' && (
              <ErrorBoundary label="Docker">
                <DockerDashboard
                  projectId={project.id}
                  opener={{
                    onTerminal: (command, title) => {
                      editorState.openTerminal(command, title);
                      onTab('code');
                    },
                    onBrowser: (url) => {
                      editorState.openBrowser(url);
                      onTab('code');
                    },
                  }}
                />
              </ErrorBoundary>
            )}
            {active && tab === 'team' && !room && (
              <ErrorBoundary label="The team">
                <TeamView project={project} actions={actions} onStart={startMember} focus={teamFocus} />
              </ErrorBoundary>
            )}
            {active && room && (
              <ErrorBoundary label="The room">
                <Suspense fallback={<div className="flex-1" />}>
                  <RoomView
                    project={project}
                    visible={active}
                    actions={actions}
                    onOpenTeam={(memberId) => {
                      setTeamFocus(memberId);
                      setTeamPart('members');
                    }}
                    onOpenTasks={() => onTab('tasks')}
                    onOpenSession={(path) => {
                      void chooseWorkspace(path);
                      onTab('code');
                    }}
                    onStart={startMember}
                  />
                </Suspense>
              </ErrorBoundary>
            )}
            {(tab === 'code' || editorState.tabs.length > 0 || panel.terminals.length > 0) && (
              <ErrorBoundary label="The code" shown={tab === 'code'}>
                <CodeView
                  project={project}
                  editor={editorState}
                  visible={active && tab === 'code'}
                  panel={panel}
                  onPanel={setPanel}
                  tools={viewTools}
                />
              </ErrorBoundary>
            )}
            {active && tab === 'skills' && skillsPart === 'skills' && (
              <ErrorBoundary label="The skills">
                <SkillsView project={project} actions={actions} />
              </ErrorBoundary>
            )}
            {active && tab === 'skills' && skillsPart === 'mcp' && (
              <ErrorBoundary label="MCP">
                <McpView project={project} actions={actions} />
              </ErrorBoundary>
            )}
            {active && tab === 'automations' && (
              <ErrorBoundary label="The automations">
                <AutomationsView project={project} />
              </ErrorBoundary>
            )}
            {tab === 'design' && (
              // Keyed by the copy it shows: picking another session or repository opens the design there afresh.
              <ErrorBoundary key={`${project.workspace ?? ''}|${project.repoFocus ?? ''}`} label="The design">
                <DesignView
                  project={project}
                  actions={actions}
                  visible={active}
                  onBrowse={(url, title) => {
                    editorState.openBrowser(url, title);
                    onTab('code');
                  }}
                />
              </ErrorBoundary>
            )}
            {/* Only on screen: the inbox answers its keys (j/k, d/f/r) on the whole window. */}
            {active && tab === 'inbox' && (
              <ErrorBoundary label="The inbox">
                <InboxView projects={onlyProject} actions={actions} onOpen={(_, next) => onTab(next)} scoped />
              </ErrorBoundary>
            )}
            {active && tab === 'memory' && (
              <ErrorBoundary label="The memory">
                <MemoryView project={project} showNotes={explorer} />
              </ErrorBoundary>
            )}

            {/* A project out of sight keeps only its Code tab (its terminals and agents run on): the other views, its
                overview included, mount again when it comes back. */}
            {active && (
              <ErrorBoundary label="The overview" shown={tab === 'overview'}>
                <ProjectOverviewTabs
                  project={project}
                  actions={actions}
                  onOpenSettings={onOpenSettings}
                  titleBar={tab === 'overview'}
                  shown={tab === 'overview'}
                  editing={editing}
                  onEdit={() => setEditing(true)}
                  onEditingDone={() => setEditing(false)}
                  onTab={onTab}
                  onBrowse={(url, title) => {
                    editorState.openBrowser(url, title);
                    onTab('code');
                  }}
                />
              </ErrorBoundary>
            )}
          </div>
          {/* The Memory tab has its own right panel, the notes, in the explorer's place: the files wait hidden. The
              files stand on the side chosen in Settings, the same on every tab. */}
          {active && explorer && !room && (
            <div className={explorerPlace(tab, explorerSide)}>
              <ErrorBoundary label="The files" compact size="w-60 shrink-0">
                <FileExplorer
                  key={project.workspace ?? 'project'}
                  side={explorerSide}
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
                  onOpenCommit={(path, commit) => {
                    editorState.openCommit(path, commit);
                    onTab('code');
                  }}
                  onOpenMerge={(path) => {
                    editorState.openMerge(path);
                    onTab('code');
                  }}
                  onCompare={(left, right) => {
                    editorState.openCompare(left, right);
                    onTab('code');
                  }}
                />
              </ErrorBoundary>
            </div>
          )}
        </div>
        {sessionTools.dialogs}
        {active && project.path && (
          <>
            <SessionPanelHost project={project} />
            <SessionNudge project={project} />
          </>
        )}
        {renaming && <RenameDialog project={project} actions={actions} onClose={() => setRenaming(false)} />}
      </ProjectSettings>
    </ActiveProject>
  );
}

/** The sidebar glyph with its panel filled in: a panel that shows, as Hide sessions says. */
function SidebarOpenIcon(props: IconProps) {
  return <SidebarSimpleIcon {...props} variant="duotone" />;
}

/** The explorer's toggle: the panel on its side (getnothing draws it on the left), tinted while open. */
function ExplorerIcon({ side, open }: { side: 'left' | 'right'; open: boolean }) {
  return (
    <SidebarSimpleIcon
      variant={open ? 'duotone' : undefined}
      className={`size-4 ${side === 'left' ? '' : '-scale-x-100'}`}
    />
  );
}

/**
 * Where the explorer stands: hidden behind the Memory tab's notes, the Design tab's own panels and the Inbox, else first (left) or
 * last (right).
 */
function explorerPlace(tab: ProjectTab, side: 'left' | 'right'): string {
  if (tab === 'memory' || tab === 'design' || tab === 'inbox') return 'hidden';
  return side === 'left' ? 'order-first flex shrink-0' : 'contents';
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

function isAgentKind(value: string): value is AgentKind {
  return value in AGENT_NAMES;
}
