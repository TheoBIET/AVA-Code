import type { Editor } from '@tiptap/react';
import { ArrowUp, AtSign, ShieldCheck, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { api, type SlashCommand } from '@/lib/api';
import { baseName } from '@/lib/format';

import { FileIcon } from '../FileExplorer';
import { MarkdownEditor } from '../MarkdownEditor';
import { Button, IconButton } from '../ui';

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

/**
 * The chat's composer: Enter sends, Shift+Enter adds a line, `/` lists the agent's commands and `@` the project's
 * files, filtered as they are typed (arrows, Enter or Tab to pick, Escape to close).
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
  cost,
  model,
  mode,
}: {
  projectId: string;
  agentName: string;
  /** The agent's commands; null until it has said them. */
  commands: SlashCommand[] | null;
  draft: string;
  onDraft: (text: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  running: boolean;
  stopped: boolean;
  cost: number | null;
  model: string | null;
  /** Claude Code's permission mode, or Codex's approval setting. */
  mode: string | null;
}) {
  const editor = useRef<Editor | null>(null);
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const triggerRef = useRef<Trigger | null>(null);
  // Escape closes the list until the text before the caret changes.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [files, setFiles] = useState<string[] | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const wantsFiles = trigger?.kind === 'file' && files === null;
  useEffect(() => {
    if (!wantsFiles) return;
    let live = true;
    api.listFiles(projectId).then(
      (all) => live && setFiles(all),
      () => live && setFiles([]),
    );
    return () => {
      live = false;
    };
  }, [wantsFiles, projectId]);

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
    const next = triggerOf(before, first);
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

  return (
    <div className="glass relative rounded-[18px] pt-3 pr-2.5 pb-2 pl-3.5 transition-shadow duration-200 focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_22%,transparent),0_18px_40px_-14px_var(--ava-glass-depth)]">
      {open && (
        <div
          ref={list}
          role="listbox"
          aria-label={trigger.kind === 'command' ? 'Commands' : 'Files'}
          className="rounded-plate absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 animate-lift overflow-y-auto bg-panel p-[5px] shadow-[inset_0_0_0_1px_var(--color-border-strong),0_18px_40px_-14px_var(--ava-glass-depth)]"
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
              className={`rounded-control flex h-8 w-full cursor-default items-center gap-2 px-2.5 text-left ${i === current ? 'bg-active' : ''}`}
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
      <div className="max-h-48 min-h-10 overflow-y-auto px-0.5 text-[14px] leading-[22px]">
        <MarkdownEditor
          value={draft}
          onChange={onDraft}
          onSubmit={onSubmit}
          submitOnEnter
          label={`Message ${agentName}`}
          placeholder={stopped ? 'The agent stopped.' : `Reply to ${agentName}, / for commands, @ for a file`}
          onKeyDown={onKeyDown}
          onCaret={onCaret}
          editorRef={editor}
        />
      </div>
      <div className="flex h-8 items-center gap-1">
        <IconButton
          label="Mention a file (@)"
          onClick={() =>
            editor.current
              ?.chain()
              .focus()
              .insertContent(draft.trim() ? ' @' : '@')
              .run()
          }
        >
          <AtSign />
        </IconButton>
        {mode && (
          <span
            title="Permission mode, from Settings › Agents"
            className="rounded-chip ml-1 inline-flex h-[22px] items-center gap-1.5 px-[7px] text-xs text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)]"
          >
            <ShieldCheck className="size-3.5" />
            {modeLabel(mode)}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate px-1.5 text-right text-xs text-faint">
          {[agentName, model].filter(Boolean).join(' · ')}
          {cost !== null && ` · last turn $${cost.toFixed(2)}`}
        </span>
        {running ? (
          <Button variant="secondary" onClick={onStop} aria-label="Stop" className="rounded-full">
            <Square className="fill-current" />
            Stop
          </Button>
        ) : (
          <IconButton
            label="Send (Enter; Shift+Enter adds a line)"
            variant="primary"
            disabled={!draft.trim() || stopped}
            onClick={onSubmit}
            className="ml-1 size-[30px]! rounded-full"
          >
            <ArrowUp />
          </IconButton>
        )}
      </div>
    </div>
  );
}

/** `acceptEdits` reads "Accept edits", `on-request` "On request". */
function modeLabel(mode: string): string {
  const words = mode
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]/g, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
