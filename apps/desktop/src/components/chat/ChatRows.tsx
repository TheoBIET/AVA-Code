import {
  CaretRightIcon,
  CheckIcon,
  CircleNotchIcon,
  CopyIcon,
  FileTextIcon,
  GlobeIcon,
  KanbanIcon,
  ListChecksIcon,
  MagnifyingGlassIcon,
  NotePencilIcon,
  TerminalWindowIcon,
  UsersIcon,
  WrenchIcon,
  XIcon,
} from '@getnothing/icons';
import { useEffect, useRef, useState } from 'react';

import type { ChatRow } from '@/lib/chatRows';
import { baseName } from '@/lib/format';
import type { IconComponent } from '@/lib/icons';

import { FileIcon } from '../FileExplorer';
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
  if (status === 'running') return <CircleNotchIcon className="size-3.5 shrink-0 animate-spin text-muted" />;
  if (status === 'failed') return <XIcon className="size-3.5 shrink-0 text-danger" />;
  return <CheckIcon className="size-3.5 shrink-0 text-success" />;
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

/** What a tool does, for its icon and the sentence a run of calls folds into. */
type ToolKind = { id: string; icon: IconComponent; verb: string; one: string; many: string };

const KINDS: { test: RegExp; kind: ToolKind }[] = [
  {
    test: /^(read|view|cat|read_file)$/i,
    kind: { id: 'read', icon: FileTextIcon, verb: 'Read', one: 'read', many: 'files' },
  },
  {
    test: /edit|write|patch|notebook/i,
    kind: { id: 'edit', icon: NotePencilIcon, verb: 'Edit', one: 'edited', many: 'files' },
  },
  {
    test: /^(bash|shell|exec|exec_command|local_shell|run|terminal)$/i,
    kind: { id: 'run', icon: TerminalWindowIcon, verb: 'Ran', one: 'ran', many: 'commands' },
  },
  {
    test: /^(grep|glob|ls|search|find|file_search|search_files)$/i,
    kind: { id: 'search', icon: MagnifyingGlassIcon, verb: 'Search', one: 'searched', many: 'searches' },
  },
  { test: /^web/i, kind: { id: 'web', icon: GlobeIcon, verb: 'Web', one: 'looked up', many: 'pages' } },
  { test: /todo|plan/i, kind: { id: 'plan', icon: ListChecksIcon, verb: 'Plan', one: 'updated', many: 'plans' } },
  // The boards' reading tools (list_tasks, get_messages…) change nothing.
  {
    test: /boards_(list|get)_/i,
    kind: { id: 'boardRead', icon: KanbanIcon, verb: 'Board', one: 'looked at', many: 'boards' },
  },
  {
    test: /board|task_|tasks/i,
    kind: { id: 'board', icon: KanbanIcon, verb: 'Board', one: 'updated', many: 'tasks' },
  },
  { test: /^(task|agent)$/i, kind: { id: 'agent', icon: UsersIcon, verb: 'Agent', one: 'started', many: 'agents' } },
];

export function toolKind(name: string): ToolKind {
  return (
    KINDS.find((k) => k.test.test(name))?.kind ?? {
      id: name,
      icon: WrenchIcon,
      verb: name,
      one: 'called',
      many: 'tools',
    }
  );
}

/** A file's name, or a command or a search as it was given. */
const objectOf = (tool: ToolRow, kind: ToolKind) =>
  kind.id === 'read' || kind.id === 'edit' ? baseName(tool.summary) || tool.summary : tool.summary;

/**
 * A run of calls as one sentence: "Read invoice.ts, searched Math.round", or "Read 3 files, ran 2 commands" once
 * there are several of a kind.
 */
export function toolSentence(tools: ToolRow[]): string {
  const byKind = new Map<string, { kind: ToolKind; tools: ToolRow[] }>();
  for (const tool of tools) {
    const kind = toolKind(tool.name);
    const entry = byKind.get(kind.id) ?? { kind, tools: [] };
    entry.tools.push(tool);
    byKind.set(kind.id, entry);
  }
  const parts = [...byKind.values()].map(({ kind, tools: list }) => {
    const first = list[0];
    if (list.length === 1 && first) {
      const object = objectOf(first, kind);
      return kind.id === first.name || !object ? `${kind.one} ${first.name}` : `${kind.one} ${object}`;
    }
    return `${kind.one} ${list.length} ${kind.many}`;
  });
  const shown = parts.length > 3 ? [...parts.slice(0, 3), `${parts.length - 3} more`] : parts;
  const text = shown.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Tool calls in a row fold into one quiet line that says what they did; open, each call shows on a line of its own,
 * and its input and output on a click.
 */
export function Tools({ tools, focus }: { tools: ToolRow[]; focus: Focus }) {
  const [open, setOpen] = useState(false);
  const holds = focus !== null && tools.some((t) => t.id === focus.id);
  // A call picked in the side panel opens its group.
  const [opened, setOpened] = useState<Focus>(null);
  if (holds && opened !== focus) {
    setOpened(focus);
    setOpen(true);
  }
  const failed = tools.some((t) => t.status === 'failed');
  const running = tools.some((t) => t.status === 'running');
  return (
    <div className="flex flex-col items-start">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex max-w-full min-w-0 cursor-default items-center gap-1.5 rounded-[7px] py-[3px] pr-2 pl-1 text-left text-[12.5px] text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground"
      >
        <CaretRightIcon
          className={`size-3.5 shrink-0 text-faint transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
        />
        <span className="truncate">{toolSentence(tools)}</span>
        {running && <CircleNotchIcon className="size-3.5 shrink-0 animate-spin" />}
        {failed && !running && <XIcon className="size-3.5 shrink-0 text-danger" title="A call failed" />}
      </button>
      {open && (
        <div className="mt-1 ml-[11px] flex w-[calc(100%-11px)] flex-col border-l border-border pl-2">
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
    <div ref={host} className={`rounded-control transition-colors duration-100 ${flash ? 'bg-active' : ''}`}>
      <button
        type="button"
        aria-expanded={details ? open : undefined}
        disabled={!details}
        onClick={() => setOpen(!open)}
        title={tool.at ? clock(tool.at) : undefined}
        className="flex h-7 w-full cursor-default items-center gap-2 rounded-control px-2 text-left text-[12.5px] hover:bg-hover disabled:hover:bg-transparent"
      >
        <StatusIcon status={tool.status} />
        <span className="shrink-0 font-medium text-foreground">{tool.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted">{tool.summary}</span>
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
    <div className="overflow-hidden rounded-control bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]">
      <div className="flex h-6 items-center justify-between border-b border-border pr-0.5 pl-2 text-[11px] text-muted">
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
      {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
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
        className="inline-flex cursor-default items-center gap-1.5 rounded-[7px] py-[3px] pr-2 pl-1 text-[12.5px] text-muted hover:bg-hover hover:text-foreground"
      >
        <CaretRightIcon
          className={`size-3.5 shrink-0 text-faint transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
        />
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
      className={`pointer-events-none absolute -top-3 right-1 z-10 flex h-6 items-center gap-1 rounded-control bg-panel px-1 opacity-0 shadow-[inset_0_0_0_1px_var(--color-border),0_2px_6px_-2px_var(--ava-glass-depth)] transition-opacity duration-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100`}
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
  agentName,
  onOpenFile,
  onAnswer,
  onRestart,
  onQuote,
}: {
  row: Exclude<ChatRow, { kind: 'tool' }>;
  projectId: string;
  /** Who the chat is with: Claude Code, Codex, a bot. */
  agentName: string;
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
        <div className="flex justify-end">
          <div
            className="group relative max-w-[78%]"
            onContextMenu={(e) => openMenu(e, messageMenu(row.text, onQuote))}
          >
            <div className="rounded-[16px_16px_6px_16px] bg-panel px-3.5 py-[9px] shadow-[inset_0_0_0_1px_var(--color-border)]">
              {row.text && <p className="break-words whitespace-pre-wrap">{row.text}</p>}
              {row.attachments && row.attachments.length > 0 && (
                <ul className={`flex flex-wrap gap-1.5 ${row.text ? 'mt-2' : ''}`}>
                  {row.attachments.map((path) => (
                    <li
                      key={path}
                      title={path}
                      className="inline-flex h-6 max-w-56 items-center gap-1.5 rounded-chip bg-plate-2 px-1.5 text-xs text-muted"
                    >
                      <FileIcon name={baseName(path)} className="size-3.5 shrink-0" />
                      <span className="truncate">{baseName(path)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Actions text={row.text} at={row.at} />
          </div>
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
        <div className="rounded-plate bg-panel p-3.5 shadow-[inset_0_0_0_1px_var(--color-border-strong),0_6px_16px_-8px_var(--ava-glass-depth)]">
          <p className="text-muted">
            <span className="font-medium text-foreground">{agentName}</span> asks to run{' '}
            <span className="font-medium text-foreground">{row.tool}</span>
          </p>
          {row.summary && (
            <pre className="mt-2 max-h-32 overflow-auto rounded-control bg-plate-2 px-3 py-2 font-mono text-[12px] whitespace-pre-wrap">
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
        <p className="flex items-center gap-2 pl-1 text-[12.5px] text-muted">
          {row.answer ? <CheckIcon className="size-3.5 text-success" /> : <XIcon className="size-3.5 text-danger" />}
          <span>{row.answer ? 'Allowed' : 'Denied'}</span>
          <span className="shrink-0 font-medium text-foreground">{row.tool}</span>
          <span className="min-w-0 truncate font-mono text-[12px]">{row.summary}</span>
        </p>
      );
    case 'notice':
      return <p className="pl-1 text-[12.5px] text-muted">{row.text}</p>;
    case 'error':
      return <p className="rounded-control bg-danger/10 px-3 py-2 text-danger">{row.text}</p>;
    case 'exit':
      return (
        <div className="flex flex-col gap-2 pl-1 text-muted">
          <div className="flex items-center gap-3">
            <span>{agentName} stopped.</span>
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
