import { ArrowDown, GitBranch, MessageSquare, PanelRight, SquareTerminal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AGENT_NAMES, type AgentKind, type ChatEvent, type Project } from '@/lib/api';
import { type ChatRow, type ChatState, emptyChat, foldChat, hasConversation, replayChat } from '@/lib/chatRows';
import { type DemoChat, playDemoChat } from '@/lib/demoChat';
import { chatAnswer, chatClose, chatHistory, chatInterrupt, chatOpen, chatSend, native } from '@/lib/native';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { agentEnded, agentOutput, seen } from '@/lib/sessionActivity';
import { keyOf } from '@/lib/tasks';

import { ChatComposer } from './chat/ChatComposer';
import { type Focus, formatElapsed, grouped, Row, type ToolRow, Tools, toolKind } from './chat/ChatRows';
import { ChatSidePanel } from './chat/ChatSidePanel';
import { Creature, type CreatureState } from './Creature';
import { plainText } from './MarkdownEditor';
import { useSessionsWithAgent } from './room/useRoomAgents';
import { type TabOption, Tabs } from './Tabs';
import { IconButton } from './ui';

const VIEWS: TabOption<'chat' | 'terminal'>[] = [
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'terminal', label: 'Terminal', icon: SquareTerminal },
];

/** The agents of the chats, by chat: to end one before its conversation goes on elsewhere. */
const processes = new Map<string, number>();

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
  workspace,
  conversation,
  resume,
  prompt,
  notice,
  mode,
  visible,
  onConversation,
  onOpenFile,
  onSwitch,
}: {
  projectId: string;
  /** For the session's task, shown in the bar and the side panel. */
  project?: Project | null;
  chatId: string;
  agent: AgentKind;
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
  onConversation: (id: string) => void;
  onOpenFile: (path: string) => void;
  onSwitch: () => void;
}) {
  const [chat, setChat] = useState<ChatState>(emptyChat);
  const [running, setRunning] = useState(false);
  const [ready, setReady] = useState(false);
  const [draft, setDraftState] = useState(() => localStorage.getItem(draftKey(chatId)) ?? '');
  const [queue, setQueue] = useState<string[]>([]);
  const [generation, setGeneration] = useState(0);
  const [stopped, setStopped] = useState(false);
  // The side panel shows unless it was closed.
  const [panel, setPanel] = useState(() => localStorage.getItem('ava.chat.panel') !== 'closed');
  const [focus, setFocus] = useState<Focus>(null);
  // Once opened, the panel stays mounted while hidden: its terminal keeps its shell.
  const [panelOpened, setPanelOpened] = useState(panel);
  if (panel && !panelOpened) setPanelOpened(true);
  const [atBottom, setAtBottom] = useState(true);
  // The process id, as state too: the side panel reads its processes.
  const [processId, setProcessId] = useState<number | null>(null);
  const process = useRef<number | null>(null);
  const demo = useRef<DemoChat | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const latest = useRef({ onConversation, workspace, prompt });
  latest.current = { onConversation, workspace, prompt };
  const known = useRef(conversation);

  useEffect(() => {
    if (visible && workspace) seen(workspace);
  }, [visible, workspace]);

  // The agent's events are folded together once a frame: a streamed reply arrives word by word.
  const buffered = useRef<ChatEvent[]>([]);
  const frame = useRef(0);
  const doSend = useCallback(function send(text: string) {
    setRunning(true);
    if (!native) {
      demo.current?.send(text);
      return;
    }
    const id = process.current;
    if (id === null) return;
    // The turn ends at once; the toast's Retry sends the same words again.
    chatSend(id, text).catch((e: unknown) => {
      setRunning(false);
      setChat((c) => foldChat(c, { type: 'turnEnd' }));
      notify.error('Couldn’t send the message', e, { id: 'chat-send', retry: () => send(text) });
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
          doSend(note);
        }
      }
    };
    setStopped(false);
    setReady(false);
    void (async () => {
      const history = generation === 0 || buffered.current.length === 0 ? await chatHistory(chatId) : [];
      if (cancelled) return;
      if (generation === 0) setChat(replayChat(history));
      if (!native) {
        setChat(emptyChat);
        demo.current = playDemoChat(agent, onEvent);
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
          mode,
          notice: generation === 0 ? notice : null,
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
      }
    })();
    return () => {
      cancelled = true;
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

  // What is said while a turn runs, or before the agent is ready, goes out afterwards.
  useEffect(() => {
    const [next, ...rest] = queue;
    if (next === undefined || running || !ready) return;
    setQueue(rest);
    doSend(next);
  }, [queue, running, ready, doSend]);

  useEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [chat.rows, queue, running]);

  // Replies grow after they render (Markdown a beat later, code coloured, images loaded): the chat follows them.
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const inner = content.current;
    const el = scroller.current;
    if (!inner || !el) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  function setDraft(text: string) {
    setDraftState(text);
    if (text) localStorage.setItem(draftKey(chatId), text);
    else localStorage.removeItem(draftKey(chatId));
  }

  function togglePanel() {
    setPanel(!panel);
    localStorage.setItem('ava.chat.panel', panel ? 'closed' : 'open');
  }

  function scrollToBottom() {
    const el = scroller.current;
    if (!el) return;
    pinned.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }

  function submit() {
    // The agent reads plain text: the editor's Markdown escapes (`snake\_case`) are taken out.
    const text = plainText(draft).trim();
    if (!text) return;
    setDraft('');
    if (running || !ready) setQueue((q) => [...q, text]);
    else doSend(text);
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

  const groups = useMemo(() => grouped(chat.rows), [chat.rows]);
  const last = chat.rows.at(-1);
  const asking = chat.rows.some((r) => r.kind === 'permission' && r.answer === null);
  const working = running && !asking && !(last?.kind === 'assistant' && last.streaming);
  let state: CreatureState = 'idle';
  if (asking) state = 'waiting';
  else if (running) state = 'working';
  else if (!stopped && chat.rows.some((r) => r.kind === 'assistant')) state = 'done';

  // The session the chat runs in: its name, branch and task, in the bar.
  const sessions = useSessionsWithAgent(projectId);
  const session = sessions.find((s) => s.path === workspace) ?? null;
  const task = (session?.taskId && project?.tasks.find((t) => t.id === session.taskId)) || null;

  // Once the thread runs under the bar, the bar turns to glass; the composer floats over the thread's end.
  const [scrolled, setScrolled] = useState(false);
  const composer = useRef<HTMLDivElement>(null);
  const [composerHeight, setComposerHeight] = useState(120);
  useEffect(() => {
    const el = composer.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setComposerHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="flex min-h-0 flex-1">
      <div className="@container/chat relative min-h-0 min-w-0 flex-1">
        <div
          ref={scroller}
          className="absolute inset-0 isolate overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget;
            const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            pinned.current = bottom;
            if (bottom !== atBottom) setAtBottom(bottom);
            const under = el.scrollTop > 4;
            if (under !== scrolled) setScrolled(under);
          }}
        >
          <div
            ref={content}
            style={{ paddingBottom: composerHeight + 40 }}
            className="mx-auto flex w-[min(680px,100%-48px)] flex-col gap-[22px] pt-[68px] text-[14px] leading-[22px]"
          >
            {chat.rows.length === 0 && !running && (
              <p className="py-10 text-center text-muted">Ask {AGENT_NAMES[agent]} anything about this project.</p>
            )}
            {groups.map((group) =>
              group.kind === 'tools' ? (
                <Tools key={group.key} tools={group.tools} focus={focus} />
              ) : (
                <Row
                  key={group.key}
                  row={group.row}
                  projectId={projectId}
                  onOpenFile={onOpenFile}
                  onAnswer={answer}
                  onRestart={() => setGeneration((g) => g + 1)}
                  onQuote={(quote) => setDraft(draft.trim() ? `${draft}\n\n${quote}\n\n` : `${quote}\n\n`)}
                  agent={agent}
                />
              ),
            )}
            {queue.map((text, i) => (
              <p
                key={`${i}-${text}`}
                className="ml-auto max-w-[78%] truncate rounded-[16px_16px_6px_16px] px-3.5 py-[9px] text-muted shadow-[inset_0_0_0_1px_var(--color-border)]"
              >
                <span className="text-faint">Queued · </span>
                {text}
              </p>
            ))}
            {working && <Working agent={agent} rows={chat.rows} />}
          </div>
        </div>
        {/* The bar: the agent as its creature, where it works, Chat or Terminal, and the side panel. */}
        <header
          className={`absolute inset-x-2 top-2 z-10 flex h-11 items-center gap-2 rounded-[14px] pr-1.5 pl-2.5 transition-[background-color,box-shadow] duration-200 ${
            scrolled ? 'glass' : ''
          }`}
        >
          <Creature kind={agent} state={state} size={22} ring="var(--color-glass-ring)" />
          <span className="shrink-0 font-semibold whitespace-nowrap">{session?.name ?? AGENT_NAMES[agent]}</span>
          {session?.branch && (
            <span
              title={`Branch ${session.branch}`}
              className="rounded-chip hidden h-[22px] min-w-0 items-center gap-1.5 px-[7px] text-xs text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)] @[560px]/chat:inline-flex"
            >
              <GitBranch className="size-3.5 shrink-0" />
              <span className="truncate font-mono text-[11.5px]">{session.branch}</span>
              {session.ahead > 0 && <span className="num shrink-0 text-faint">↑{session.ahead}</span>}
            </span>
          )}
          {task && project && (
            <span
              className="rounded-chip bg-accent-soft text-accent-text shrink-0 px-1.5 text-xs leading-[22px]"
              title={task.title}
            >
              {keyOf(project, task)}
            </span>
          )}
          {chat.model && !session && <span className="truncate font-mono text-xs text-faint">{chat.model}</span>}
          <span className="flex-1" />
          <Tabs
            label="Show the agent as"
            value="chat"
            options={VIEWS}
            onChange={(view) => view === 'terminal' && onSwitch()}
          />
          <IconButton
            label={panel ? 'Hide the side panel' : 'Show the task, tools, changes and a terminal'}
            aria-pressed={panel}
            className={panel ? 'bg-active text-foreground' : ''}
            onClick={togglePanel}
          >
            <PanelRight />
          </IconButton>
        </header>
        {!atBottom && (
          <IconButton
            label="Scroll to the latest message"
            variant="secondary"
            onClick={scrollToBottom}
            style={{ bottom: composerHeight + 28 }}
            className="absolute left-1/2 z-10 -translate-x-1/2 rounded-full"
          >
            <ArrowDown />
          </IconButton>
        )}
        <div ref={composer} className="absolute bottom-3.5 left-1/2 z-10 w-[min(712px,100%-32px)] -translate-x-1/2">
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
            cost={chat.cost}
            model={chat.model}
            mode={mode}
          />
        </div>
      </div>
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
          onJump={(id) => setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }))}
          onOpenFile={onOpenFile}
        />
      )}
    </div>
  );
}

/**
 * The agent at work, under the thread: its creature, what it does now (the call that runs, else "Working") and for
 * how long this turn has run. Still: only the creature's badge says it lives.
 */
function Working({ agent, rows }: { agent: AgentKind; rows: ChatRow[] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const latest = [...rows].reverse();
  const tool = latest.find((r): r is ToolRow => r.kind === 'tool' && r.status === 'running');
  const asked = latest.find((r) => r.kind === 'user');
  const since = asked && 'at' in asked ? asked.at : undefined;
  return (
    <p className="flex items-center gap-2.5 text-[13px]">
      <Creature kind={agent} state="working" size={20} ring="var(--color-window)" />
      <span className="min-w-0 truncate text-muted">
        {tool ? (
          <>
            {toolKind(tool.name).verb === tool.name ? tool.name : toolKind(tool.name).verb}{' '}
            <span className="font-mono text-[12px]">{tool.summary}</span>
          </>
        ) : (
          'Working'
        )}
      </span>
      {since !== undefined && <span className="num shrink-0 text-faint">· {formatElapsed(now - since)}</span>}
    </p>
  );
}
