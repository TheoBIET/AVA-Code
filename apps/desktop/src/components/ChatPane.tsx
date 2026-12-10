import { ArrowDown, Loader2, PanelRight, SquareTerminal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AGENT_NAMES, type AgentKind, type ChatEvent } from '@/lib/api';
import { type ChatState, emptyChat, foldChat, hasConversation, replayChat } from '@/lib/chatRows';
import { type DemoChat, playDemoChat } from '@/lib/demoChat';
import { chatAnswer, chatClose, chatHistory, chatInterrupt, chatOpen, chatSend, native } from '@/lib/native';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { agentEnded, agentOutput, seen } from '@/lib/sessionActivity';

import { ChatComposer } from './chat/ChatComposer';
import { type Focus, grouped, Row, Tools } from './chat/ChatRows';
import { ChatSidePanel } from './chat/ChatSidePanel';
import { plainText } from './MarkdownEditor';
import { ProviderIcon } from './ProviderIcon';
import { IconButton } from './ui';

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
  const [panel, setPanel] = useState(() => localStorage.getItem('ava.chat.panel') === 'open');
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
  const working =
    running &&
    !chat.rows.some((r) => r.kind === 'permission' && r.answer === null) &&
    !(last?.kind === 'assistant' && last.streaming);

  return (
    <div className="flex min-h-0 flex-1 bg-window">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 text-[12px] text-muted">
          <ProviderIcon kind={agent} className="size-3.5 shrink-0" />
          <span className="shrink-0 font-medium whitespace-nowrap text-foreground">{AGENT_NAMES[agent]}</span>
          {chat.model && <span className="truncate font-mono">{chat.model}</span>}
          <span className="flex-1" />
          <IconButton label="Open as terminal" size="sm" onClick={onSwitch}>
            <SquareTerminal />
          </IconButton>
          <IconButton
            label={panel ? 'Hide tools, processes and terminal' : 'Show tools, processes and terminal'}
            size="sm"
            aria-pressed={panel}
            className={panel ? 'text-foreground' : ''}
            onClick={togglePanel}
          >
            <PanelRight />
          </IconButton>
        </header>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scroller}
            className="min-h-0 flex-1 overflow-y-auto"
            onScroll={(e) => {
              const el = e.currentTarget;
              const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
              pinned.current = bottom;
              if (bottom !== atBottom) setAtBottom(bottom);
            }}
          >
            <div ref={content} className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-4 text-[13px]">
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
                <p key={`${i}-${text}`} className="truncate rounded-lg px-3 py-1 text-muted">
                  Queued · {text}
                </p>
              ))}
              {working && (
                <p className="flex items-center gap-2 text-muted">
                  <Loader2 className="size-3.5 animate-spin" />
                  Working
                </p>
              )}
            </div>
          </div>
          {!atBottom && (
            <IconButton
              label="Scroll to the latest message"
              variant="secondary"
              onClick={scrollToBottom}
              className="absolute bottom-2 left-1/2 z-10 -translate-x-1/2 bg-panel"
            >
              <ArrowDown />
            </IconButton>
          )}
        </div>
        <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-1 pb-4">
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
          visible={visible && panel}
          onJump={(id) => setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }))}
          onOpenFile={onOpenFile}
          onClose={togglePanel}
        />
      )}
    </div>
  );
}
