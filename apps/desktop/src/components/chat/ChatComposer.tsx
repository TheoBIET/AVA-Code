import { ArrowUpIcon, AtIcon, PaperclipIcon, SquareIcon, XIcon } from '@getnothing/icons';
import type { Editor } from '@tiptap/react';
import { SquareSlash } from 'lucide-react';
import { type DragEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { api, type SlashCommand } from '@/lib/api';
import { type Quote, quoteLabel } from '@/lib/chatQuote';
import { baseName } from '@/lib/format';
import { notify } from '@/lib/notify';

import { FileIcon } from '../FileExplorer';
import { MarkdownEditor } from '../MarkdownEditor';
import { IconButton } from '../ui';
import { AddButton, ComposerMenu, ContextRing, MenuRow, MicButton } from './ComposerParts';

/** What the caret is completing: a `/command` at the start of the message, or an `@file` anywhere. */
type Trigger = { kind: 'command' | 'file'; query: string; before: string };

type Item = { kind: 'command'; key: string; command: SlashCommand } | { kind: 'file'; key: string; path: string };

const LIMIT = 50;

/** What the list says when nothing shows: still loading, or nothing matches. */
function emptyText(kind: Trigger['kind'], loading: boolean, agentName: string): string {
  if (kind === 'file') return loading ? 'Reading the files…' : 'No file matches.';
  return loading ? `${agentName} has not listed its commands yet.` : 'No command matches.';
}

function triggerOf(before: string, first: boolean): Trigger | null {
  const command = first ? /^\/(\S*)$/.exec(before) : null;
  if (command) return { kind: 'command', query: command[1] ?? '', before };
  const file = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (file) return { kind: 'file', query: file[1] ?? '', before };
  return null;
}

/** Commands whose name starts with what is typed first, then those that hold it, then by their description. */
function matchCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  const rank = (c: SlashCommand) => {
    const name = c.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    if (name.split(/[:-]/).some((part) => part.startsWith(q))) return 1;
    if (name.includes(q)) return 2;
    if (c.description.toLowerCase().includes(q)) return 3;
    return -1;
  };
  return commands
    .map((c) => ({ c, r: rank(c) }))
    .filter(({ r }) => r >= 0)
    .sort((a, b) => a.r - b.r)
    .slice(0, LIMIT)
    .map(({ c }) => c);
}

/** Files whose name starts with what is typed first, then those whose path holds it. */
function matchFiles(files: string[], query: string): string[] {
  const q = query.toLowerCase();
  if (!q) return files.slice(0, LIMIT);
  const named: string[] = [];
  const pathed: string[] = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    if (baseName(lower).startsWith(q)) named.push(file);
    else if (lower.includes(q)) pathed.push(file);
    if (named.length >= LIMIT) break;
  }
  return [...named, ...pathed].slice(0, LIMIT);
}

/** The files to send with the next message: staged (copied to a temporary folder) as they are added. */
export function useAttachments() {
  const [attachments, setAttachments] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  function add(files: File[]) {
    if (!files.length) return;
    void Promise.all(files.map((file) => api.chatStageFile(file))).then(
      (paths) => setAttachments((list) => [...list, ...paths.filter((p) => !list.includes(p))]),
      (e: unknown) => notify.error('Couldn’t attach the file', e),
    );
  }
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  /** Drop handlers for a whole chat: files dropped anywhere on it are attached. */
  const dropZone = {
    onDragOver: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    },
    onDragLeave: (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
        setDragging(false);
    },
    onDropCapture: (event: DragEvent) => {
      setDragging(false);
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      add([...event.dataTransfer.files]);
    },
  };
  return {
    attachments,
    dragging,
    add,
    remove: (path: string) => setAttachments((list) => list.filter((p) => p !== path)),
    clear: () => setAttachments([]),
    dropZone,
  };
}

export type Attachments = ReturnType<typeof useAttachments>;

/**
 * The chat's composer, as Orca's: the message (Enter sends, Shift+Enter adds a line, `/` lists the agent's commands
 * and `@` the project's files, filtered as they are typed), the files that go with it, then a row of controls: "+"
 * (photos and files, a file mention, a command), what the caller adds (the permission mode), the model, the context
 * ring, dictation and send or stop. Under it, a quiet line of where the agent works (`footer`).
 */
export function ChatComposer({
  projectId,
  agentName,
  commands,
  draft,
  onDraft,
  onSubmit,
  onStop,
  running,
  stopped,
  files: attached,
  controls = null,
  model = null,
  usage = null,
  footer = null,
  quotes = null,
}: {
  /** Where `@` finds files; null offers none. */
  projectId: string | null;
  agentName: string;
  /** The agent's commands; null until it has said them. */
  commands: SlashCommand[] | null;
  draft: string;
  onDraft: (text: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  running: boolean;
  stopped: boolean;
  files: Attachments;
  /** After "+": the permission mode. */
  controls?: ReactNode;
  /** The model picker, right of the row. */
  model?: ReactNode;
  usage?: { used: number | null; window: number | null } | null;
  footer?: ReactNode;
  /** Lines of code added from the Code tab ("Add to chat"): sent first, each a removable chip. */
  quotes?: { list: Quote[]; remove: (quote: Quote) => void } | null;
}) {
  const editor = useRef<Editor | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const triggerRef = useRef<Trigger | null>(null);
  // Escape closes the list until the text before the caret changes.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [files, setFiles] = useState<string[] | null>(null);
  const list = useRef<HTMLDivElement>(null);

  // The project's files are read once, when `@` is first typed.
  const fileProject = trigger?.kind === 'file' && files === null ? projectId : null;
  useEffect(() => {
    if (fileProject === null) return;
    let live = true;
    api.listFiles(fileProject).then(
      (all) => live && setFiles(all),
      () => live && setFiles([]),
    );
    return () => {
      live = false;
    };
  }, [fileProject]);

  const items = useMemo<Item[]>(() => {
    if (!trigger) return [];
    if (trigger.kind === 'command') {
      return matchCommands(commands ?? [], trigger.query).map((command) => ({
        kind: 'command',
        key: `c:${command.name}`,
        command,
      }));
    }
    return matchFiles(files ?? [], trigger.query).map((path) => ({ kind: 'file', key: `f:${path}`, path }));
  }, [trigger, commands, files]);

  const open = trigger !== null && dismissed !== trigger.before;
  const current = Math.min(active, Math.max(0, items.length - 1));

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current, open]);

  function onCaret(before: string, first: boolean) {
    // Without a project there are no files to mention, and without commands no `/` list.
    let next = triggerOf(before, first);
    if (next?.kind === 'file' && projectId === null) next = null;
    if (next?.kind === 'command' && commands === null && projectId === null) next = null;
    const was = triggerRef.current;
    if (was?.before === next?.before && was?.kind === next?.kind) return;
    triggerRef.current = next;
    setTrigger(next);
    setActive(0);
  }

  function pick(item: Item | undefined) {
    const view = editor.current;
    if (!item || !view || !trigger) return;
    const { from } = view.state.selection;
    const start = from - trigger.query.length - 1;
    const text = item.kind === 'file' ? `@${item.path} ` : (item.command.insert ?? `/${item.command.name} `);
    const chain = view.chain().focus().deleteRange({ from: start, to: from });
    if (text.includes('\n')) chain.insertContent(text, { contentType: 'markdown' }).run();
    else chain.insertContent(text).run();
  }

  function onKeyDown(event: KeyboardEvent): boolean {
    if (!open) return false;
    if (event.key === 'Escape') {
      setDismissed(trigger.before);
      return true;
    }
    if (items.length === 0) return false;
    const down = event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'n');
    const up = event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'p');
    if (down || up) {
      setActive((current + (down ? 1 : items.length - 1)) % items.length);
      return true;
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      pick(items[current]);
      return true;
    }
    return false;
  }

  /** Starts a mention or a command where the caret is, as typing its character would. */
  function begin(character: '@' | '/') {
    const view = editor.current;
    if (!view) return;
    if (character === '/') view.chain().focus().clearContent().insertContent('/').run();
    else
      view
        .chain()
        .focus()
        .insertContent(draft.trim() ? ' @' : '@')
        .run();
  }

  const quoted = quotes?.list ?? [];
  // A quote just added: the caret waits after it, to say what to do with it.
  const quoteCount = useRef(quoted.length);
  useEffect(() => {
    if (quoted.length > quoteCount.current) editor.current?.commands.focus('end');
    quoteCount.current = quoted.length;
  }, [quoted.length]);
  const canSend = (draft.trim() !== '' || attached.attachments.length > 0 || quoted.length > 0) && !stopped;

  return (
    <div className="@container/composer">
      <div
        onPasteCapture={(event) => {
          // A pasted image or file is attached, not pasted as text.
          const pasted = [...event.clipboardData.files];
          if (!pasted.length) return;
          event.preventDefault();
          event.stopPropagation();
          attached.add(pasted);
        }}
        className={`glass relative rounded-[18px] pt-3 pr-2 pb-2 pl-2 transition-shadow duration-200 focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_22%,transparent),0_18px_40px_-14px_var(--ava-glass-depth)] ${
          attached.dragging ? 'shadow-[0_0_0_2px_var(--color-accent),0_18px_40px_-14px_var(--ava-glass-depth)]' : ''
        }`}
      >
        {open && (
          <div
            ref={list}
            role="listbox"
            aria-label={trigger.kind === 'command' ? 'Commands' : 'Files'}
            className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 animate-lift overflow-y-auto rounded-plate bg-panel p-[5px] shadow-[inset_0_0_0_1px_var(--color-border-strong),0_18px_40px_-14px_var(--ava-glass-depth)]"
          >
            {items.length === 0 && (
              <p className="px-2.5 py-1.5 text-muted">
                {emptyText(trigger.kind, trigger.kind === 'command' ? commands === null : files === null, agentName)}
              </p>
            )}
            {items.map((item, i) => (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={i === current}
                data-index={i}
                // The editor keeps the focus: the pick inserts where the caret is.
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => i !== current && setActive(i)}
                onClick={() => pick(item)}
                className={`flex h-8 w-full cursor-default items-center gap-2 rounded-control px-2.5 text-left ${i === current ? 'bg-active' : ''}`}
              >
                {item.kind === 'command' ? (
                  <>
                    <span className="shrink-0 font-medium text-foreground">/{item.command.name}</span>
                    {item.command.hint && (
                      <span className="max-w-[30%] shrink-0 truncate font-mono text-[11px] text-muted">
                        {item.command.hint}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate text-muted">{item.command.description}</span>
                    {item.command.source && (
                      <span className="shrink-0 text-[11px] text-muted">{item.command.source}</span>
                    )}
                  </>
                ) : (
                  <>
                    <FileIcon name={baseName(item.path)} className="size-4" />
                    <span className="shrink-0 text-foreground">{baseName(item.path)}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" dir="rtl">
                      {item.path.split('/').slice(0, -1).join('/')}
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
        )}
        {quoted.length > 0 && (
          <ul aria-label="Quoted code" className="mb-2 flex flex-wrap gap-1.5 px-1.5">
            {quoted.map((quote) => (
              <li
                key={quoteLabel(quote)}
                title={`${quoteLabel(quote)}\n\n${quote.code.split('\n').slice(0, 12).join('\n')}`}
                className="inline-flex h-7 max-w-72 items-center gap-1.5 rounded-control bg-panel pr-0.5 pl-2 text-xs shadow-[inset_0_0_0_1px_var(--color-border)]"
              >
                <FileIcon name={baseName(quote.path)} className="size-3.5 shrink-0" />
                <span className="truncate">{baseName(quote.path)}</span>
                <span className="num shrink-0 font-mono text-[11px] text-muted">
                  {quote.from === quote.to ? `L${quote.from}` : `L${quote.from}-${quote.to}`}
                </span>
                <IconButton label={`Remove ${quoteLabel(quote)}`} size="sm" onClick={() => quotes?.remove(quote)}>
                  <XIcon className="size-3!" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        {attached.attachments.length > 0 && (
          <ul aria-label="Attached files" className="mb-2 flex flex-wrap gap-1.5 px-1.5">
            {attached.attachments.map((path) => (
              <li
                key={path}
                title={path}
                className="inline-flex h-7 max-w-60 items-center gap-1.5 rounded-control bg-panel pr-0.5 pl-2 text-xs shadow-[inset_0_0_0_1px_var(--color-border)]"
              >
                <FileIcon name={baseName(path)} className="size-3.5 shrink-0" />
                <span className="truncate">{baseName(path)}</span>
                <IconButton label={`Remove ${baseName(path)}`} size="sm" onClick={() => attached.remove(path)}>
                  <XIcon className="size-3!" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        <div className="max-h-48 min-h-10 overflow-y-auto px-2 text-[14px] leading-[22px]">
          <MarkdownEditor
            value={draft}
            onChange={onDraft}
            onSubmit={() => canSend && onSubmit()}
            submitOnEnter
            label={`Message ${agentName}`}
            placeholder={stopped ? `${agentName} stopped.` : placeholderFor(agentName, projectId !== null, commands)}
            onKeyDown={onKeyDown}
            onCaret={onCaret}
            editorRef={editor}
          />
        </div>
        <div className="flex h-[30px] items-center gap-1">
          <ComposerMenu button={(toggle, isOpen) => <AddButton toggle={toggle} open={isOpen} />} width={240}>
            {(close) => (
              <>
                <MenuRow
                  icon={PaperclipIcon}
                  label="Add photos and files…"
                  onSelect={() => {
                    close();
                    picker.current?.click();
                  }}
                />
                {projectId !== null && (
                  <MenuRow
                    icon={AtIcon}
                    label="Mention a file"
                    shortcut="@"
                    onSelect={() => {
                      close();
                      begin('@');
                    }}
                  />
                )}
                {commands !== null && commands.length > 0 && (
                  <MenuRow
                    icon={SquareSlash}
                    label="Run a command"
                    shortcut="/"
                    onSelect={() => {
                      close();
                      begin('/');
                    }}
                  />
                )}
              </>
            )}
          </ComposerMenu>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              attached.add([...(event.target.files ?? [])]);
              event.target.value = '';
            }}
          />
          {controls}
          <span className="flex-1" />
          {model}
          {usage?.used != null && usage.window != null && usage.window > 0 && (
            <ContextRing used={usage.used} window={usage.window} />
          )}
          <MicButton onFocusEditor={() => editor.current?.commands.focus()} />
          {running ? (
            <IconButton label="Stop" variant="secondary" onClick={onStop} className="size-[30px]! rounded-full">
              <SquareIcon variant="fill" className="size-3!" />
            </IconButton>
          ) : (
            <IconButton
              label="Send (Enter; Shift+Enter adds a line)"
              variant="primary"
              disabled={!canSend}
              onClick={onSubmit}
              className="size-[30px]! rounded-full"
            >
              <ArrowUpIcon />
            </IconButton>
          )}
        </div>
      </div>
      {footer && (
        <div className="mt-1 flex h-6 min-w-0 items-center gap-1 overflow-hidden px-2 text-xs text-faint">{footer}</div>
      )}
    </div>
  );
}

function placeholderFor(agentName: string, mentions: boolean, commands: SlashCommand[] | null): string {
  const hints = [commands !== null || mentions ? '/ for commands' : '', mentions ? '@ for a file' : '']
    .filter(Boolean)
    .join(', ');
  return hints ? `Reply to ${agentName}, ${hints}` : `Message ${agentName}`;
}
