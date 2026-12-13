import { ArrowDownIcon } from '@getnothing/icons';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import type { ChatRow } from '@/lib/chatRows';

import type { AgentState } from '../AgentMark';
import { IconButton } from '../ui';
import { type Attachments } from './ChatComposer';
import { type Focus, formatElapsed, grouped, Row, type ToolRow, Tools, toolKind } from './ChatRows';

/** Who a chat is with: its name, and its mark (an agent's logo or its bot's face) in a state, at a size, on a ring. */
export type ChatWho = {
  name: string;
  mark: (state: AgentState, size: number, ring: string) => ReactNode;
};

/**
 * A conversation in one centred column: the messages, tool calls folded, what waits to be sent, the agent at work;
 * a bar at the top that turns to glass once the thread runs under it, and the composer floating over the thread's
 * end. The projects' chats and Home's share it; each brings its own bar and composer.
 */
export function ChatThread({
  who,
  rows,
  queue,
  running,
  focus,
  projectId,
  empty,
  bar,
  composer,
  files,
  onOpenFile,
  onAnswer,
  onRestart,
  onQuote,
}: {
  who: ChatWho;
  rows: ChatRow[];
  /** Messages said while a turn runs, sent after it. */
  queue: string[];
  running: boolean;
  focus: Focus;
  /** For Markdown's relative images; empty outside a project. */
  projectId: string;
  /** What shows before anything is said. */
  empty: ReactNode;
  /** The bar's contents, given whether the thread runs under it. */
  bar: ReactNode;
  composer: ReactNode;
  /** Files dropped anywhere on the thread are attached. */
  files: Attachments;
  onOpenFile: (path: string) => void;
  onAnswer: (request: string, allow: boolean, always: boolean) => void;
  onRestart: () => void;
  onQuote: (quote: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [rows, queue, running]);

  // Replies grow after they render (Markdown a beat later, code coloured, images loaded): the chat follows them.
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

  // The composer floats over the thread's end: the thread leaves it room.
  const composerBox = useRef<HTMLDivElement>(null);
  const [composerHeight, setComposerHeight] = useState(120);
  useEffect(() => {
    const el = composerBox.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setComposerHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  function scrollToBottom() {
    const el = scroller.current;
    if (!el) return;
    pinned.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }

  const groups = useMemo(() => grouped(rows), [rows]);
  const last = rows.at(-1);
  const asking = rows.some((r) => r.kind === 'permission' && r.answer === null);
  const working = running && !asking && !(last?.kind === 'assistant' && last.streaming);

  return (
    <div className="@container/chat relative min-h-0 min-w-0 flex-1" {...files.dropZone}>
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
          {rows.length === 0 && !running && empty}
          {groups.map((group) =>
            group.kind === 'tools' ? (
              <Tools key={group.key} tools={group.tools} focus={focus} />
            ) : (
              <Row
                key={group.key}
                row={group.row}
                projectId={projectId}
                onOpenFile={onOpenFile}
                onAnswer={onAnswer}
                onRestart={onRestart}
                onQuote={onQuote}
                agentName={who.name}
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
          {working && <Working who={who} rows={rows} />}
        </div>
      </div>
      <header
        className={`absolute inset-x-2 top-2 z-10 flex h-11 items-center gap-2 rounded-[14px] pr-1.5 pl-2.5 transition-[background-color,box-shadow] duration-200 ${
          scrolled ? 'glass' : ''
        }`}
      >
        {bar}
      </header>
      {!atBottom && (
        <IconButton
          label="Scroll to the latest message"
          variant="secondary"
          onClick={scrollToBottom}
          style={{ bottom: composerHeight + 28 }}
          className="absolute left-1/2 z-10 -translate-x-1/2 rounded-full"
        >
          <ArrowDownIcon />
        </IconButton>
      )}
      <div ref={composerBox} className="absolute bottom-2 left-1/2 z-10 w-[min(712px,100%-32px)] -translate-x-1/2">
        {composer}
      </div>
    </div>
  );
}

/** The state of the agent's mark in the bar: waiting on a question, working, done once it has answered. */
export function chatState(rows: ChatRow[], running: boolean, stopped: boolean): AgentState {
  if (rows.some((r) => r.kind === 'permission' && r.answer === null)) return 'waiting';
  if (running) return 'working';
  if (!stopped && rows.some((r) => r.kind === 'assistant')) return 'done';
  return 'idle';
}

/**
 * The agent at work, under the thread: its mark, what it does now (the call that runs, else "Working") and for how
 * long this turn has run. Still: only the mark's badge says it lives.
 */
function Working({ who, rows }: { who: ChatWho; rows: ChatRow[] }) {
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
      {who.mark('working', 20, 'var(--color-window)')}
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
