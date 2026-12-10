import { Check, ChevronRight, Copy, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { AGENT_NAMES, type AgentKind } from '@/lib/api';
import type { ChatRow } from '@/lib/chatRows';

import { MarkdownPreview } from '../MarkdownPreview';
import { type MenuItem, useOverlay } from '../Overlay';
import { Button, IconButton } from '../ui';

export type ToolRow = Extract<ChatRow, { kind: 'tool' }>;

export type Group =
  | { kind: 'row'; key: string; row: Exclude<ChatRow, { kind: 'tool' }> }
  | { kind: 'tools'; key: string; tools: ToolRow[] };

/** A tool call to show and open in the conversation (the side panel's Tools); `n` repeats a click on the same one. */
export type Focus = { id: string; n: number } | null;

/** The rows, with consecutive tool calls together. */
export function grouped(rows: ChatRow[]): Group[] {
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

export function StatusIcon({ status }: { status: ToolRow['status'] }) {
  if (status === 'running') return <Loader2 className="size-3.5 shrink-0 animate-spin text-muted" />;
  if (status === 'failed') return <X className="size-3.5 shrink-0 text-danger" />;
  return <Check className="size-3.5 shrink-0 text-success" />;
}

/** `0.4s`, `12s`, `2m 05s`. */
export function formatElapsed(ms: number): string {
  if (ms < 10_000) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function clock(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** One tool call on a line; its input and output show on a click. Several in a row fold into "N tool calls". */
export function Tools({ tools, focus }: { tools: ToolRow[]; focus: Focus }) {
  const [open, setOpen] = useState(false);
  const holds = focus !== null && tools.some((t) => t.id === focus.id);
  // A call picked in the side panel opens its group.
  const [opened, setOpened] = useState<Focus>(null);
  if (holds && opened !== focus) {
    setOpened(focus);
    setOpen(true);
  }
  if (tools.length === 1 && tools[0]) return <Tool tool={tools[0]} focus={focus} />;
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
        <span className="min-w-0 flex-1 truncate text-[12px]">{[...new Set(tools.map((t) => t.name))].join(', ')}</span>
      </button>
      {open && (
        <div className="ml-4 border-l border-border pl-1">
          {tools.map((t) => (
            <Tool key={t.id} tool={t} focus={focus} />
          ))}
        </div>
      )}
    </div>
  );
}

function Tool({ tool, focus }: { tool: ToolRow; focus: Focus }) {
  const [open, setOpen] = useState(false);
  const [flash, setFlash] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const picked = focus?.id === tool.id ? focus : null;
  const [seen, setSeen] = useState<Focus>(null);
  if (picked && seen !== picked) {
    setSeen(picked);
    setOpen(true);
    setFlash(true);
  }
  useEffect(() => {
    if (!picked) return;
    host.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const timer = window.setTimeout(() => setFlash(false), 1200);
    return () => window.clearTimeout(timer);
  }, [picked]);
  const details = Boolean(tool.input || tool.output);
  return (
    <div ref={host} className={`rounded-md transition-colors duration-100 ${flash ? 'bg-active' : ''}`}>
      <button
        type="button"
        aria-expanded={details ? open : undefined}
        disabled={!details}
        onClick={() => setOpen(!open)}
        title={tool.at ? clock(tool.at) : undefined}
        className="flex h-7 w-full cursor-default items-center gap-2 rounded-md px-2 text-left hover:bg-hover disabled:hover:bg-transparent"
      >
        <StatusIcon status={tool.status} />
        <span className="shrink-0 font-medium text-foreground">{tool.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-muted">{tool.summary}</span>
        {tool.at !== undefined && tool.ended !== undefined && (
          <span className="shrink-0 text-[11px] text-muted tabular-nums">{formatElapsed(tool.ended - tool.at)}</span>
        )}
      </button>
      {open && details && (
        <div className="mx-2 mt-1 mb-2 flex flex-col gap-2">
          {tool.input && <Block label="Input" text={tool.input} />}
          {tool.output && <Block label={tool.status === 'failed' ? 'Error' : 'Output'} text={tool.output} />}
        </div>
      )}
    </div>
  );
}

function Block({ label, text }: { label: string; text: string }) {
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <div className="flex h-6 items-center justify-between border-b border-border bg-window pr-0.5 pl-2 text-[11px] text-muted">
        {label}
        <CopyButton text={text} />
      </div>
      <pre className="max-h-60 overflow-auto px-3 py-2 font-mono text-[12px] leading-snug break-words whitespace-pre-wrap text-muted">
        {text}
      </pre>
    </div>
  );
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <IconButton
      label={copied ? 'Copied' : label}
      size="sm"
      className="size-5"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setCopied(true);
      }}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
    </IconButton>
  );
}

/** What the model thought, folded: one line until it is opened. */
function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-muted hover:bg-hover"
      >
        <ChevronRight className={`size-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <span>Thought</span>
      </button>
      {open && (
        <p className="mt-1 ml-4 border-l border-border pl-3 text-[12px] leading-relaxed break-words whitespace-pre-wrap text-muted">
          {text}
        </p>
      )}
    </div>
  );
}

/** A message's time and copy button, over its top right corner on hover. */
function Actions({ text, at }: { text: string; at?: number }) {
  return (
    <div
      className={`pointer-events-none absolute -top-3 right-1 z-10 flex h-6 items-center gap-1 rounded-md border border-border bg-panel px-1 opacity-0 transition-opacity duration-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100`}
    >
      {at !== undefined && (
        <time
          dateTime={new Date(at).toISOString()}
          title={new Date(at).toLocaleString()}
          className="px-1 text-[11px] text-muted tabular-nums"
        >
          {clock(at)}
        </time>
      )}
      <CopyButton text={text} label="Copy message" />
    </div>
  );
}

/** A message as a Markdown quote. */
const quoted = (text: string) =>
  text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

/** A message's menu: copy it, or the words selected in it, and quote it in the reply. */
function messageMenu(text: string, onQuote?: (quote: string) => void): MenuItem[] {
  const selected = window.getSelection()?.toString().trim() ?? '';
  const copy = (value: string) => () => void navigator.clipboard.writeText(value);
  return [
    ...(selected ? [{ label: 'Copy selection', onSelect: copy(selected) }] : []),
    { label: 'Copy message', onSelect: copy(text) },
    { label: 'Copy as quote', onSelect: copy(quoted(text)) },
    ...(onQuote
      ? [
          'separator' as const,
          {
            label: selected ? 'Quote the selection' : 'Quote in reply',
            onSelect: () => onQuote(quoted(selected || text)),
          },
        ]
      : []),
  ];
}

export function Row({
  row,
  projectId,
  agent,
  onOpenFile,
  onAnswer,
  onRestart,
  onQuote,
}: {
  row: Exclude<ChatRow, { kind: 'tool' }>;
  projectId: string;
  agent: AgentKind;
  onOpenFile: (path: string) => void;
  onAnswer: (request: string, allow: boolean, always: boolean) => void;
  onRestart: () => void;
  /** Puts a quote of a message in the reply being written. */
  onQuote?: (quote: string) => void;
}) {
  const { openMenu } = useOverlay();
  switch (row.kind) {
    case 'user':
      return (
        <div className="group relative" onContextMenu={(e) => openMenu(e, messageMenu(row.text, onQuote))}>
          <p className="rounded-lg bg-hover px-3 py-2 break-words whitespace-pre-wrap">{row.text}</p>
          <Actions text={row.text} at={row.at} />
        </div>
      );
    case 'assistant':
      return (
        <div
          className="group chat-markdown relative"
          onContextMenu={(e) => !row.streaming && openMenu(e, messageMenu(row.text, onQuote))}
        >
          <MarkdownPreview projectId={projectId} text={row.text} path="" onOpenFile={onOpenFile} inline />
          {!row.streaming && <Actions text={row.text} at={row.at} />}
        </div>
      );
    case 'thinking':
      return <Thinking text={row.text} />;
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
