import {
  ChatIcon,
  ChatsIcon,
  FolderIcon,
  GitBranchIcon,
  LaptopIcon,
  PictureInPictureIcon,
  SidebarSimpleIcon,
  TargetIcon,
  TerminalWindowIcon,
} from '@getnothing/icons';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useLimitHits } from '@/lib/activity';
import { GOAL_CHANGED, noteInput, registerAgentInput } from '@/lib/agentInput';
import { AGENT_NAMES, type AgentKind, api, type ChatEvent, type Project, type ProjectSessions } from '@/lib/api';
import { useBranchStatus } from '@/lib/branchStatus';
import { peek } from '@/lib/cache';
import { quoteLabel, removeQuote, takeQuotes, useQuotes, withQuotes } from '@/lib/chatQuote';
import { type ChatState, emptyChat, foldChat, hasConversation, replayChat } from '@/lib/chatRows';
import { runCommand } from '@/lib/commands';
import { type DemoChat, playDemoChat } from '@/lib/demoChat';
import { baseName } from '@/lib/format';
import {
  chatAnswer,
  chatAttach,
  chatClose,
  chatHistory,
  chatInterrupt,
  chatOpen,
  chatSend,
  native,
} from '@/lib/native';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { processStarted, requestPopout, usePoppedOut } from '@/lib/popout';
import { agentAsking, agentEnded, agentOutput, seen } from '@/lib/sessionActivity';
import { keyOf } from '@/lib/tasks';
import { gateLaunch, type LaunchWait, launchLabel } from '@/lib/watchdog';
import { useMemberBot } from '@/lib/workforce';

import { AgentMark } from './AgentMark';
import { ChatComposer, useAttachments } from './chat/ChatComposer';
import type { Focus } from './chat/ChatRows';
import { ChatSidePanel } from './chat/ChatSidePanel';
import { chatState, ChatThread, type ChatWho } from './chat/ChatThread';
import {
  currentModel,
  FooterItem,
  ModelPicker,
  ModePicker,
  permissionModes,
  useMachineName,
} from './chat/ComposerParts';
import { LaunchWaiting } from './LaunchWaiting';
import { LimitBanner } from './LimitHandover';
import { plainText } from './MarkdownEditor';
import { PoppedOutNotice } from './PoppedOut';
import { useSessionsWithAgent } from './room/useRoomAgents';
import { openSessionPanel } from './SessionPanel';
import { type TabOption, Tabs } from './Tabs';
import { IconButton } from './ui';

const VIEWS: TabOption<'chat' | 'terminal'>[] = [
  { id: 'chat', label: 'Chat', icon: ChatIcon },
  { id: 'terminal', label: 'Terminal', icon: TerminalWindowIcon },
];

/** The agents of the chats, by chat: to end one before its conversation goes on elsewhere. */
const processes = new Map<string, number>();

/** The process of a chat open in this window, for a pop-out window to attach to. */
export function chatProcess(chatId: string): number | null {
  return processes.get(chatId) ?? null;
}

/** Whether the events since the last user message have not ended its turn yet. */
function turnRunning(events: ChatEvent[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const type = events[i]?.type;
    if (type === 'turnEnd' || type === 'exit') return false;
    if (type === 'user') return true;
  }
  return false;
}

/** Ends a chat's agent and waits for it to be gone. */
export async function stopChat(chatId: string): Promise<void> {
  const id = processes.get(chatId);
  processes.delete(chatId);
  if (id !== undefined) await chatClose(id).catch(() => {});
}

/** Resume notes already sent, so a chat that mounts again does not send its note twice. */
const sentPrompts = new Set<string>();

/** What is typed in a chat and not sent yet, kept per chat across tabs and restarts. */
const draftKey = (chatId: string) => `ava.chat.draft.${chatId}`;

/** The model, effort and permission mode picked in a chat's composer, kept per chat; null keeps the agent's own. */
type Picks = { model: string | null; effort: string | null; mode: string | null };
const picksKey = (chatId: string) => `ava.chat.picks.${chatId}`;

function savedPicks(chatId: string): Picks {
  let saved: unknown = null;
  try {
    saved = JSON.parse(localStorage.getItem(picksKey(chatId)) ?? 'null');
  } catch {
    // A broken entry is no pick.
  }
  const field = (key: keyof Picks) => {
    const value: unknown = saved !== null && typeof saved === 'object' ? Reflect.get(saved, key) : null;
    return typeof value === 'string' ? value : null;
  };
  return { model: field('model'), effort: field('effort'), mode: field('mode') };
}

/** The side panel shows unless it was closed: the chats share the choice. */
export const PANEL_KEY = 'ava.chat.panel';
export const panelOpen = () => localStorage.getItem(PANEL_KEY) !== 'closed';

/**
 * A chat with an agent, in a tab: what the agent says as it is written, its tool calls on one line each, and a
 * question when it needs permission. The agent runs as long as the tab shows; closing the tab ends it, and the
 * conversation is kept in a transcript, so the chat comes back as it was.
 */
export function ChatPane({
  projectId,
  project = null,
  chatId,
  agent,
  account = null,
  workspace,
  conversation,
  resume,
  prompt,
  notice,
  mode,
  visible,
  home = false,
  title = null,
  demoPlay = null,
  onConversation,
  onSent,
  onOpenFile,
  onSwitch,
  attach = null,
  popOut = true,
}: {
  projectId: string;
  /** For the session's task, shown in the bar and the side panel. */
  project?: Project | null;
  chatId: string;
  agent: AgentKind;
  /** An account id of the agent; the project's (or the active one) when null. */
  account?: string | null;
  /** The folder the agent works in: its activity shows on the session. */
  workspace: string | null;
  conversation: string | null;
  /** Resume `conversation` even though the chat has said nothing yet (it began in a terminal). */
  resume: boolean;
  /** Sent once the agent is ready (the note of an agent resumed after a restart). */
  prompt: string | null;
  notice: string | null;
  /** Claude Code's permission mode, or Codex's approval setting. */
  mode: string | null;
  visible: boolean;
  /** Home's chat: the lead, across every project, in a folder of the Mac rather than a project's. */
  home?: boolean;
  /** What the bar calls the chat; the session's or the agent's name by default. */
  title?: string | null;
  /** In `pnpm dev:web`, what plays instead of the project chat's recording: its history, then its answers. */
  demoPlay?: { history: ChatEvent[]; play: (agent: string, emit: (event: ChatEvent) => void) => DemoChat } | null;
  onConversation: (id: string) => void;
  /** A message went out (or waits in line): its words. */
  onSent?: (text: string) => void;
  onOpenFile: (path: string) => void;
  /** Shows the agent in a terminal instead; without it, the chat has no Terminal view. */
  onSwitch?: () => void;
  /** A chat already open in the main window (a pop-out window's): shown here, its agent left running when this goes. */
  attach?: number | null;
  /** The bar offers to open the chat in a window of its own. */
  popOut?: boolean;
}) {
  const [chat, setChat] = useState<ChatState>(emptyChat);
  const [running, setRunning] = useState(false);
  const [ready, setReady] = useState(false);
  const [draft, setDraftState] = useState(() => localStorage.getItem(draftKey(chatId)) ?? '');
  const [queue, setQueue] = useState<Message[]>([]);
  const [generation, setGeneration] = useState(0);
  const [stopped, setStopped] = useState(false);
  const [panel, setPanel] = useState(panelOpen);
  const [focus, setFocus] = useState<Focus>(null);
  // Once opened, the panel stays mounted while hidden: its terminal keeps its shell.
  const [panelOpened, setPanelOpened] = useState(panel);
  if (panel && !panelOpened) setPanelOpened(true);
  const [picks, setPicks] = useState(() => savedPicks(chatId));
  const limits = useLimitHits();
  const limit = workspace && !home ? limits.get(workspace) : undefined;
  const files = useAttachments();
  const quotes = useQuotes(chatId);
  // The process id, as state too: the side panel reads its processes.
  const [processId, setProcessId] = useState<number | null>(null);
  const [waiting, setWaiting] = useState<LaunchWait | null>(null);
  const process = useRef<number | null>(null);
  const demo = useRef<DemoChat | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const latest = useRef({ onConversation, workspace, prompt, picks, demoPlay });
  latest.current = { onConversation, workspace, prompt, picks, demoPlay };
  const known = useRef(conversation);
  // Shown in a pop-out window: this pane steps aside, then takes the chat back.
  const popped = usePoppedOut(attach === null ? `chat:${chatId}` : null);
  /** Where the agent's events go in this pane, set once the chat starts. */
  const eventsTo = useRef<(event: ChatEvent) => void>(() => {});

  useEffect(() => {
    if (visible && workspace) seen(workspace);
  }, [visible, workspace]);

  // The agent's events are folded together once a frame: a streamed reply arrives word by word.
  const buffered = useRef<ChatEvent[]>([]);
  const frame = useRef(0);
  const doSend = useCallback(function send(message: Message) {
    setRunning(true);
    if (!native) {
      demo.current?.send(message.text, message.attachments);
      return;
    }
    const id = process.current;
    if (id === null) return;
    // The turn ends at once; the toast's Retry sends the same words again.
    chatSend(id, message.text, message.attachments).catch((e: unknown) => {
      setRunning(false);
      setChat((c) => foldChat(c, { type: 'turnEnd' }));
      notify.error('Couldn’t send the message', e, { id: 'chat-send', retry: () => send(message) });
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const flush = () => {
      frame.current = 0;
      const events = buffered.current;
      buffered.current = [];
      if (events.length) setChat((c) => events.reduce(foldChat, c));
    };
    const onEvent = (arrived: ChatEvent) => {
      if (cancelled) return;
      const event = arrived.at === undefined ? { ...arrived, at: Date.now() } : arrived;
      buffered.current.push(event);
      frame.current ||= requestAnimationFrame(flush);
      const where = latest.current.workspace;
      if ((event.type === 'delta' || event.type === 'tool') && where) agentOutput(where, () => visibleRef.current);
      if (event.type === 'user') setRunning(true);
      if (event.type === 'turnEnd') setRunning(false);
      if (event.type === 'exit') {
        setRunning(false);
        setReady(false);
        setStopped(true);
        if (where) agentEnded(where);
      }
      if (event.type === 'ready' && event.conversation) {
        known.current = event.conversation;
        latest.current.onConversation(event.conversation);
        setReady(true);
        const note = latest.current.prompt;
        if (note && !sentPrompts.has(chatId)) {
          sentPrompts.add(chatId);
          doSend({ text: note, attachments: [] });
        }
      }
    };
    eventsTo.current = onEvent;
    setStopped(false);
    setReady(false);
    // A pop-out window's pane attaches to the chat the main window started: no launch, no new process.
    if (attach !== null && native) {
      void (async () => {
        const history = await chatHistory(chatId);
        if (cancelled) return;
        setChat(replayChat(history));
        setRunning(turnRunning(history));
        try {
          await chatAttach(attach, onEvent);
        } catch (e: unknown) {
          onEvent({ type: 'exit', error: e instanceof Error ? e.message : String(e) });
          return;
        }
        if (cancelled) return;
        process.current = attach;
        setProcessId(attach);
        setReady(true);
      })();
      return () => {
        cancelled = true;
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        process.current = null;
        setProcessId(null);
      };
    }
    // The agent asks the watchdog first: it may wait in line while the machine is short of resources.
    const launch = gateLaunch(projectId, launchLabel(agent, null, latest.current.workspace), setWaiting);
    void (async () => {
      const history =
        generation === 0 || buffered.current.length === 0
          ? await chatHistory(chatId, { projectId, agent, conversation: known.current })
          : [];
      if (cancelled) return;
      if (generation === 0) setChat(replayChat(history));
      const decided = await launch.gate;
      if (cancelled) return;
      if (!decided.go) {
        onEvent({ type: 'exit', error: 'Start cancelled: the agent did not start.' });
        return;
      }
      if (!native) {
        const recorded = latest.current.demoPlay;
        setChat(recorded ? replayChat(recorded.history) : emptyChat);
        demo.current = (recorded?.play ?? playDemoChat)(agent, onEvent);
        return;
      }
      const started = await chatOpen(
        {
          projectId,
          chatId,
          agent,
          workspace,
          conversation: known.current,
          resume: resume || hasConversation(history) || generation > 0,
          // A conversation opened again goes on with the mode it last ran with, before the configured one.
          mode: latest.current.picks.mode,
          defaultMode: mode,
          notice: generation === 0 ? notice : null,
          model: latest.current.picks.model,
          effort: latest.current.picks.effort,
          ticket: decided.ticket,
          account,
        },
        onEvent,
      ).catch((e: unknown) => {
        if (!cancelled) onEvent({ type: 'exit', error: e instanceof Error ? e.message : String(e) });
        return null;
      });
      if (started === null) return;
      if (cancelled) void chatClose(started);
      else {
        process.current = started;
        setProcessId(started);
        processes.set(chatId, started);
        processStarted();
      }
    })();
    return () => {
      cancelled = true;
      launch.cancel();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      demo.current?.stop();
      demo.current = null;
      if (process.current !== null) void chatClose(process.current);
      process.current = null;
      setProcessId(null);
      processes.delete(chatId);
      const where = latest.current.workspace;
      if (where) agentEnded(where);
    };
    // The agent starts when the tab opens (or restarts); the rest is read as it is then.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, generation]);

  // Back from a pop-out window: what was said there shows, and the events come here again.
  const wasPopped = useRef(false);
  useEffect(() => {
    if (popped) {
      wasPopped.current = true;
      return;
    }
    if (!wasPopped.current) return;
    wasPopped.current = false;
    const id = process.current;
    if (!native || id === null) return;
    let cancelled = false;
    void chatHistory(chatId).then(async (history) => {
      if (cancelled) return;
      setChat(replayChat(history));
      setRunning(turnRunning(history));
      await chatAttach(id, (event) => eventsTo.current(event)).catch((e: unknown) =>
        notify.error('Couldn’t bring the chat back', e),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [popped, chatId]);

  // What is said while a turn runs, or before the agent is ready, goes out afterwards.
  useEffect(() => {
    const [next, ...rest] = queue;
    if (next === undefined || running || !ready) return;
    setQueue(rest);
    doSend(next);
  }, [queue, running, ready, doSend]);

  function setDraft(text: string) {
    setDraftState(text);
    if (text) localStorage.setItem(draftKey(chatId), text);
    else localStorage.removeItem(draftKey(chatId));
  }

  function togglePanel() {
    setPanel(!panel);
    localStorage.setItem(PANEL_KEY, panel ? 'closed' : 'open');
  }

  function submit() {
    // The agent reads plain text: the editor's Markdown escapes (`snake\_case`) are taken out.
    const typed = plainText(draft).trim();
    const message = { text: withQuotes(typed, quotes), attachments: files.attachments };
    if (!message.text && !message.attachments.length) return;
    // In a session, `/btw …` is asked aside and `/goal …` sets the session's goal (goals.rs).
    if (session && quotes.length === 0 && intercept(message.text)) {
      setDraft('');
      return;
    }
    setDraft('');
    files.clear();
    takeQuotes(chatId);
    if (workspace) noteInput(workspace);
    onSent?.(typed || quotes.map(quoteLabel).join(', ') || message.attachments.map(baseName).join(', '));
    send(message);
  }

  /** Sends now, or after the turn in progress. */
  function send(message: Message) {
    if (running || !ready) setQueue((q) => [...q, message]);
    else doSend(message);
  }

  /** `/btw <question>` and `/goal <text>` (or `/goal clear`) in a session's chat: AVA's, not the agent's. */
  function intercept(text: string): boolean {
    if (!workspace) return false;
    const aside = /^\/btw\b\s*([\s\S]*)$/i.exec(text);
    if (aside) {
      openSessionPanel(projectId, workspace, 'aside', aside[1]?.trim() || undefined);
      return true;
    }
    const goal = /^\/goal\b\s*([\s\S]*)$/i.exec(text);
    if (!goal) return false;
    const words = goal[1]?.trim() ?? '';
    // `/goal` alone shows the goal, as Claude Code does.
    if (!words) {
      openSessionPanel(projectId, workspace, 'session');
      return true;
    }
    const where = workspace;
    const told = () => window.dispatchEvent(new CustomEvent(GOAL_CHANGED, { detail: where }));
    if (words.toLowerCase() === 'clear') {
      api.clearSessionGoal(projectId, where).then(
        (say) => {
          if (say) send({ text: say, attachments: [] });
          told();
        },
        (e: unknown) => notify.error('Couldn’t clear the goal', e),
      );
      return true;
    }
    api.setSessionGoal(projectId, where, words, agent, null).then(
      (start) => {
        send({ text: start.prompt, attachments: [] });
        told();
      },
      (e: unknown) => notify.error('Couldn’t set the goal', e),
    );
    return true;
  }

  // A goal's next prompt or a re-brief reaches this chat's agent (lib/agentInput.ts).
  const outside = useRef({ send, stop });
  outside.current = { send, stop };
  useEffect(() => {
    if (!workspace || home) return;
    return registerAgentInput(workspace, {
      send: (text) => outside.current.send({ text, attachments: [] }),
      interrupt: () => outside.current.stop(),
    });
  }, [workspace, home]);

  /** A picker changed: kept for the chat, and told to the agent at once (Codex takes it with its next turn). */
  function pick(change: Partial<Picks>) {
    const next = { ...picks, ...change };
    // Another model may not take the effort picked for the one before.
    if (change.model !== undefined && next.effort) {
      const chosen = chat.models?.find((m) => m.value === change.model);
      if (chosen && !chosen.efforts.includes(next.effort)) next.effort = null;
    }
    setPicks(next);
    localStorage.setItem(picksKey(chatId), JSON.stringify(next));
    const id = process.current;
    if (!native || id === null) return;
    void optimistic({
      call: () => api.chatConfigure(id, change.model ?? null, change.effort ?? null, change.mode ?? null),
      error: 'Couldn’t change the chat’s settings',
      id: 'chat-configure',
    });
  }

  function stop() {
    if (!native) demo.current?.interrupt();
    else if (process.current !== null) {
      const id = process.current;
      void optimistic({ call: () => chatInterrupt(id), error: 'Couldn’t stop the agent', id: 'chat-stop' });
    }
    setQueue([]);
  }

  function answer(request: string, allow: boolean, always: boolean) {
    if (!native) demo.current?.answer(request, allow);
    else if (process.current !== null) {
      // The answer shows at once; a failure asks again.
      const id = process.current;
      void optimistic({
        apply: () => setChat((c) => foldChat(c, { type: 'answered', request, allowed: allow })),
        call: () => chatAnswer(id, request, allow, always),
        rollback: () =>
          setChat((c) => ({
            ...c,
            rows: c.rows.map((r) => (r.kind === 'permission' && r.request === request ? { ...r, answer: null } : r)),
          })),
        error: 'Couldn’t answer the agent',
      });
    }
  }

  // The session the chat runs in: its name, branch and task, in the bar; its folder and branch under the composer.
  const sessions = useSessionsWithAgent(projectId);
  const session = sessions.find((s) => s.path === workspace) ?? null;
  const task = (session?.taskId && project?.tasks.find((t) => t.id === session.taskId)) || null;
  const bot = useMemberBot(project)(session?.memberId);

  const state = chatState(chat.rows, running, stopped);
  // A permission waiting for its answer shows on the session's badge, wherever the user is.
  const asking = state === 'waiting';
  useEffect(() => {
    if (!workspace || !asking) return;
    agentAsking(workspace, agent);
    return () => agentAsking(workspace, null);
  }, [workspace, asking, agent]);
  const who: ChatWho = {
    name: bot?.name ?? AGENT_NAMES[agent],
    mark: (shown, size, ring) => <AgentMark kind={agent} bot={bot} state={shown} size={size} ring={ring} />,
  };
  const folderBranch = peek<ProjectSessions>(`sessions:${projectId}`)?.branch ?? null;
  // The project's folder on screen has its branch in the status bar, read live; another one, as last listed.
  const shownBranch = useBranchStatus()?.branch ?? null;
  let branch = shownBranch ?? folderBranch;
  if (session) branch = session.branch;
  else if (project?.workspace) branch = folderBranch;
  const folder = baseName(project?.path ?? workspace ?? '');
  const machine = useMachineName();

  const models = chat.models ?? [];
  const model = currentModel(models, picks.model, chat.model);
  const effort = picks.effort ?? chat.effort ?? model?.defaultEffort ?? null;
  // An ACP agent's own modes (OpenCode's build and plan) replace Claude Code's permission modes.
  const ownModes = chat.modes?.map((m) => ({ id: m.id, label: m.label, detail: m.detail || undefined })) ?? null;
  const permissioned = agent === 'claude' || agent === 'codex';
  let shownMode = picks.mode ?? chat.mode ?? mode ?? (agent === 'codex' ? 'on-request' : 'default');
  if (!permissioned) shownMode = (ownModes?.some((m) => m.id === picks.mode) ? picks.mode : chat.mode) ?? '';

  return (
    <div className="relative flex min-h-0 flex-1">
      {popped && <PoppedOutNotice label={popped} what="chat" />}
      {waiting && <LaunchWaiting wait={waiting} />}
      <ChatThread
        who={who}
        rows={chat.rows}
        queue={queue.map((m) => m.text || m.attachments.map(baseName).join(', '))}
        running={running}
        focus={focus}
        projectId={projectId}
        files={files}
        empty={
          <p className="py-10 text-center text-muted">
            {home
              ? `Ask ${AGENT_NAMES[agent]} anything across your projects: it reads every board, the teams and the memory.`
              : `Ask ${AGENT_NAMES[agent]} anything about this project.`}
          </p>
        }
        onOpenFile={onOpenFile}
        onAnswer={answer}
        onRestart={() => setGeneration((g) => g + 1)}
        onQuote={(quote) => setDraft(draft.trim() ? `${draft}\n\n${quote}\n\n` : `${quote}\n\n`)}
        bar={
          <>
            {/* The bar: the agent as its mark, where it works, Chat or Terminal, and the side panel. */}
            <AgentMark kind={agent} bot={bot} state={state} size={22} ring="var(--color-glass-ring)" />
            <span className="shrink-0 font-semibold whitespace-nowrap">
              {title ?? session?.name ?? bot?.name ?? AGENT_NAMES[agent]}
            </span>
            {session?.branch && (
              <span
                title={`Branch ${session.branch}`}
                className="hidden h-[22px] min-w-0 items-center gap-1.5 rounded-chip px-[7px] text-xs text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)] @[560px]/chat:inline-flex"
              >
                <GitBranchIcon className="size-3.5 shrink-0" />
                <span className="truncate font-mono text-[11.5px]">{session.branch}</span>
                {session.ahead > 0 && <span className="num shrink-0 text-faint">↑{session.ahead}</span>}
              </span>
            )}
            {task && project && (
              <span
                className="shrink-0 rounded-chip bg-accent-soft px-1.5 text-xs leading-[22px] text-accent-text"
                title={task.title}
              >
                {keyOf(project, task)}
              </span>
            )}
            {session?.goal && workspace && (
              <button
                type="button"
                onClick={() => openSessionPanel(projectId, workspace, 'session')}
                title={`Goal: ${session.goal.text}`}
                className="hidden h-[22px] min-w-0 items-center gap-1.5 rounded-chip px-[7px] text-xs text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)] hover:bg-hover hover:text-foreground @[640px]/chat:inline-flex"
              >
                <TargetIcon
                  className={`size-3.5 shrink-0 ${session.goal.status === 'met' ? 'text-success' : 'text-accent-text'}`}
                />
                <span className="max-w-40 truncate">{session.goal.text}</span>
                {!session.goal.native && (
                  <span className="num shrink-0 text-faint">
                    {session.goal.turns}/{session.goal.maxTurns}
                  </span>
                )}
              </button>
            )}
            <span className="flex-1" />
            {session && workspace && (
              <IconButton
                label="Ask aside (/btw): a question about this session, while its agent keeps working"
                onClick={() => openSessionPanel(projectId, workspace, 'aside')}
              >
                <ChatsIcon />
              </IconButton>
            )}
            {onSwitch && (
              <Tabs
                label="Show the agent as"
                value="chat"
                options={VIEWS}
                onChange={(view) => view === 'terminal' && onSwitch()}
              />
            )}
            {popOut && attach === null && !home && (
              <IconButton
                label="Open in new window"
                onClick={() => void requestPopout({ projectId, tab: `chat:${chatId}` })}
              >
                <PictureInPictureIcon />
              </IconButton>
            )}
            <IconButton
              label={panel ? 'Hide the side panel' : 'Show the task, tools, changes and a terminal'}
              aria-pressed={panel}
              className={panel ? 'bg-active text-foreground' : ''}
              onClick={togglePanel}
            >
              <SidebarSimpleIcon className="-scale-x-100" />
            </IconButton>
          </>
        }
        composer={
          <>
            {limit && (
              <div className="mb-2 overflow-hidden rounded-plate shadow-[inset_0_0_0_1px_var(--color-border)]">
                <LimitBanner hit={limit} projectId={projectId} />
              </div>
            )}
            <ChatComposer
              projectId={projectId}
              agentName={AGENT_NAMES[agent]}
              commands={chat.commands}
              draft={draft}
              onDraft={setDraft}
              onSubmit={submit}
              onStop={stop}
              running={running}
              stopped={stopped}
              files={files}
              quotes={{ list: quotes, remove: (quote) => removeQuote(chatId, quote) }}
              usage={chat.usage}
              controls={
                permissioned || ownModes ? (
                  <ModePicker
                    modes={ownModes ?? permissionModes(agent)}
                    own={ownModes !== null}
                    value={shownMode}
                    onChange={(m) => pick({ mode: m })}
                  />
                ) : null
              }
              model={
                <ModelPicker
                  models={chat.models}
                  model={model}
                  fallback={chat.model}
                  effort={effort}
                  onModel={(value) => pick({ model: value })}
                  onEffort={(value) => pick({ effort: value })}
                />
              }
              footer={
                <>
                  {machine && (
                    <FooterItem icon={LaptopIcon} className="hidden shrink-0 @[560px]/composer:flex">
                      {machine}
                    </FooterItem>
                  )}
                  {home && (
                    <FooterItem icon={FolderIcon} title={workspace ?? 'Your home folder'}>
                      {folder || 'Home folder'}
                    </FooterItem>
                  )}
                  {!home && folder && (
                    <FooterItem
                      icon={FolderIcon}
                      title={`${workspace ?? project?.path ?? ''}: show in the explorer`}
                      onClick={() => runCommand('showFiles')}
                    >
                      {folder}
                      <span className="text-faint"> · {session ? session.name : 'Project folder'}</span>
                    </FooterItem>
                  )}
                  {!home && branch && (
                    <FooterItem
                      icon={GitBranchIcon}
                      mono
                      title={`Branch ${branch}: open source control`}
                      onClick={() => runCommand('showChanges')}
                    >
                      {branch}
                    </FooterItem>
                  )}
                </>
              }
            />
          </>
        }
      />
      {panelOpened && (
        <ChatSidePanel
          shown={panel}
          rows={chat.rows}
          process={processId}
          running={running}
          projectId={projectId}
          workspace={workspace}
          task={task}
          project={project}
          cost={chat.cost}
          visible={visible && panel}
          tabs={home ? ['activity', 'terminal'] : undefined}
          onJump={(id) => setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }))}
          onOpenFile={onOpenFile}
        />
      )}
    </div>
  );
}

/** A message for the agent: its words and the files that go with it. */
type Message = { text: string; attachments: string[] };
