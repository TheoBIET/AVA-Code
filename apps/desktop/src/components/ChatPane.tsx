import { ArrowUp, Check, ChevronRight, Loader2, Square, SquareTerminal, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AGENT_NAMES, type AgentKind, type ChatEvent } from '@/lib/api';
import { type ChatRow, type ChatState, emptyChat, foldChat, hasConversation, replayChat } from '@/lib/chatRows';
import { type DemoChat, playDemoChat } from '@/lib/demoChat';
import { chatAnswer, chatClose, chatHistory, chatInterrupt, chatOpen, chatSend, native } from '@/lib/native';
import { agentEnded, agentOutput, seen } from '@/lib/sessionActivity';

import { MarkdownEditor } from './MarkdownEditor';
import { MarkdownPreview } from './MarkdownPreview';
import { ProviderIcon } from './ProviderIcon';
import { Button, IconButton } from './ui';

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
  const [draft, setDraft] = useState('');
  const [queue, setQueue] = useState<string[]>([]);
  const [generation, setGeneration] = useState(0);
  const [stopped, setStopped] = useState(false);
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
  const doSend = useCallback((text: string) => {
    setRunning(true);
    if (!native) {
      demo.current?.send(text);
      return;
    }
    const id = process.current;
    if (id === null) return;
    chatSend(id, text).catch((e: unknown) => {
      setRunning(false);
      setChat((c) => foldChat(c, { type: 'turnEnd', error: e instanceof Error ? e.message : String(e) }));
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
    const onEvent = (event: ChatEvent) => {
      if (cancelled) return;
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

  function submit() {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    if (running || !ready) setQueue((q) => [...q, text]);
    else doSend(text);
  }

  function stop() {
    if (!native) demo.current?.interrupt();
    else if (process.current !== null) void chatInterrupt(process.current);
    setQueue([]);
  }

  function answer(request: string, allow: boolean, always: boolean) {
    if (!native) demo.current?.answer(request, allow);
    else if (process.current !== null) {
      void chatAnswer(process.current, request, allow, always).catch(() => {});
    }
  }

  const groups = useMemo(() => grouped(chat.rows), [chat.rows]);
  const working =
    running &&
    !chat.rows.some((r) => r.kind === 'permission' && r.answer === null) &&
    !(chat.rows.at(-1)?.kind === 'assistant' && (chat.rows.at(-1) as { streaming?: boolean }).streaming);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-window">
      <header className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 text-[12px] text-muted">
        <ProviderIcon kind={agent} className="size-3.5" />
        <span className="font-medium text-foreground">{AGENT_NAMES[agent]}</span>
        {chat.model && <span className="truncate font-mono">{chat.model}</span>}
        <span className="flex-1" />
        <IconButton label="Open as terminal" size="sm" onClick={onSwitch}>
          <SquareTerminal />
        </IconButton>
      </header>
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-4 text-[13px]">
          {chat.rows.length === 0 && !running && (
            <p className="py-10 text-center text-muted">Ask {AGENT_NAMES[agent]} anything about this project.</p>
          )}
          {groups.map((group) =>
            group.kind === 'tools' ? (
              <Tools key={group.key} tools={group.tools} />
            ) : (
              <Row
                key={group.key}
                row={group.row}
                projectId={projectId}
                onOpenFile={onOpenFile}
                onAnswer={answer}
                onRestart={() => setGeneration((g) => g + 1)}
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
      <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-4">
        <div className="rounded-lg border border-border-strong bg-panel focus-within:border-accent">
          <div className="max-h-48 overflow-y-auto px-3 pt-2 text-[13px]">
            <MarkdownEditor
              value={draft}
              onChange={setDraft}
              onSubmit={submit}
              submitOnEnter
              label={`Message ${AGENT_NAMES[agent]}`}
              placeholder={stopped ? 'The agent stopped.' : `Message ${AGENT_NAMES[agent]}`}
            />
          </div>
          <div className="flex h-9 items-center gap-2 px-2">
            <span className="flex-1 truncate px-1 text-[11px] text-muted">
              {chat.cost !== null && `Last turn $${chat.cost.toFixed(2)} · `}Enter sends, Shift+Enter adds a line
            </span>
            {running ? (
              <Button variant="secondary" onClick={stop} aria-label="Stop">
                <Square className="fill-current" />
                Stop
              </Button>
            ) : (
              <IconButton label="Send" variant="primary" disabled={!draft.trim() || stopped} onClick={submit}>
                <ArrowUp />
              </IconButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

type Group =
  | { kind: 'row'; key: string; row: Exclude<ChatRow, { kind: 'tool' }> }
  | { kind: 'tools'; key: string; tools: Extract<ChatRow, { kind: 'tool' }>[] };

/** The rows, with consecutive tool calls together. */
function grouped(rows: ChatRow[]): Group[] {
  const out: Group[] = [];
  rows.forEach((row, i) => {
    if (row.kind !== 'tool') {
      out.push({ kind: 'row', key: `row-${i}`, row });
      return;
    }
    const last = out.at(-1);
    if (last?.kind === 'tools') last.tools.push(row);
    else out.push({ kind: 'tools', key: `tools-${row.id}`, tools: [row] });
  });
  return out;
}

function StatusIcon({ status }: { status: 'running' | 'done' | 'failed' }) {
  if (status === 'running') return <Loader2 className="size-3.5 shrink-0 animate-spin text-muted" />;
  if (status === 'failed') return <X className="size-3.5 shrink-0 text-danger" />;
  return <Check className="size-3.5 shrink-0 text-success" />;
}

type ToolRow = Extract<ChatRow, { kind: 'tool' }>;

/** One tool call on a line; its output shows on a click. Several in a row fold into "N tool calls". */
function Tools({ tools }: { tools: ToolRow[] }) {
  const [open, setOpen] = useState(false);
  if (tools.length === 1 && tools[0]) return <Tool tool={tools[0]} />;
  let status: ToolRow['status'] = 'done';
  if (tools.some((t) => t.status === 'failed')) status = 'failed';
  if (tools.some((t) => t.status === 'running')) status = 'running';
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-7 w-full cursor-default items-center gap-2 rounded-md px-2 text-left text-muted hover:bg-hover"
      >
        <ChevronRight className={`size-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <StatusIcon status={status} />
        <span className="font-medium text-foreground">{tools.length} tool calls</span>
      </button>
      {open && (
        <div className="ml-4 border-l border-border pl-1">
          {tools.map((t) => (
            <Tool key={t.id} tool={t} />
          ))}
        </div>
      )}
    </div>
  );
}

function Tool({ tool }: { tool: ToolRow }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        disabled={!tool.output}
        onClick={() => setOpen(!open)}
        className="flex h-7 w-full cursor-default items-center gap-2 rounded-md px-2 text-left hover:bg-hover disabled:hover:bg-transparent"
      >
        <StatusIcon status={tool.status} />
        <span className="shrink-0 font-medium text-foreground">{tool.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-muted">{tool.summary}</span>
      </button>
      {open && tool.output && (
        <pre className="mx-2 mt-1 max-h-60 overflow-auto rounded-md bg-hover px-3 py-2 font-mono text-[12px] leading-snug whitespace-pre-wrap text-muted">
          {tool.output}
        </pre>
      )}
    </div>
  );
}

function Row({
  row,
  projectId,
  agent,
  onOpenFile,
  onAnswer,
  onRestart,
}: {
  row: Exclude<ChatRow, { kind: 'tool' }>;
  projectId: string;
  agent: AgentKind;
  onOpenFile: (path: string) => void;
  onAnswer: (request: string, allow: boolean, always: boolean) => void;
  onRestart: () => void;
}) {
  switch (row.kind) {
    case 'user':
      return <p className="rounded-lg bg-hover px-3 py-2 break-words whitespace-pre-wrap">{row.text}</p>;
    case 'assistant':
      return (
        <div className="[&_.readme]:text-[13px] [&_.readme]:leading-relaxed">
          <MarkdownPreview projectId={projectId} text={row.text} path="" onOpenFile={onOpenFile} inline />
        </div>
      );
    case 'permission':
      return row.answer === null ? (
        <div className="rounded-lg border border-border-strong bg-panel p-3">
          <p className="text-muted">
            <span className="font-medium text-foreground">{row.tool}</span> asks to run
          </p>
          {row.summary && (
            <pre className="mt-2 max-h-32 overflow-auto rounded-md bg-hover px-3 py-2 font-mono text-[12px] whitespace-pre-wrap">
              {row.summary}
            </pre>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={() => onAnswer(row.request, true, false)}>
              Allow
            </Button>
            <Button variant="secondary" onClick={() => onAnswer(row.request, true, true)}>
              Always allow in this chat
            </Button>
            <Button variant="ghost" onClick={() => onAnswer(row.request, false, false)}>
              Deny
            </Button>
          </div>
        </div>
      ) : (
        <p className="flex items-center gap-2 px-2 text-muted">
          {row.answer ? <Check className="size-3.5 text-success" /> : <X className="size-3.5 text-danger" />}
          <span>{row.answer ? 'Allowed' : 'Denied'}</span>
          <span className="shrink-0 font-medium text-foreground">{row.tool}</span>
          <span className="min-w-0 truncate font-mono text-[12px]">{row.summary}</span>
        </p>
      );
    case 'notice':
      return <p className="px-2 text-[12px] text-muted">{row.text}</p>;
    case 'error':
      return <p className="rounded-md bg-danger/10 px-3 py-2 text-danger">{row.text}</p>;
    case 'exit':
      return (
        <div className="flex flex-col gap-2 px-2 text-muted">
          <div className="flex items-center gap-3">
            <span>{AGENT_NAMES[agent]} stopped.</span>
            <Button variant="secondary" onClick={onRestart}>
              Restart
            </Button>
          </div>
          {row.error && (
            <pre className="max-h-32 overflow-auto font-mono text-[12px] whitespace-pre-wrap">{row.error}</pre>
          )}
        </div>
      );
  }
}
