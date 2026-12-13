import {
  CheckSquareIcon,
  CircleIcon,
  NotePencilIcon,
  PaperPlaneTiltIcon,
  RadioButtonIcon,
  SquareIcon,
} from '@getnothing/icons';
import type { Editor } from '@tiptap/react';
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';

import { type Ask, type AskChoice, type AskQuestion, api } from '@/lib/api';
import {
  type AskDraft,
  askBranch,
  canSend,
  deliveryNote,
  draftOf,
  dropDraft,
  isAnswered,
  keepDraft,
  replyOf,
  setNote,
  setOther,
  toggleChoice,
} from '@/lib/asks';
import { reloadInbox, setInbox } from '@/lib/inbox';
import { notify } from '@/lib/notify';

import { MarkdownEditor } from './MarkdownEditor';
import { MarkdownPreview } from './MarkdownPreview';
import { Button, Input } from './ui';

/**
 * An agent's questionnaire, answered in place under its inbox row: an option per question, or "Other…" opened to write
 * one's own, a note if need be, then Send (⌘↵) or Skip. The agent gets the answer from its waiting call, from `ask_answer`, or typed into
 * its terminal (`deliveryNote` says which). `who` is the agent's name.
 */
export function AskCard({ ask, who, onDone }: { ask: Ask; who: string; onDone: () => void }) {
  const [draft, setDraft] = useState(() => draftOf(ask.id));
  const latest = useRef(draft);
  const [noteOpen, setNoteOpen] = useState(() => draft.note.trim() !== '');
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const note = useRef<Editor | null>(null);

  const change = (next: AskDraft) => {
    latest.current = next;
    keepDraft(ask.id, next);
    setDraft(next);
  };

  // "Add a note" puts the caret in it at once.
  const openNote = () => {
    setNoteOpen(true);
    window.setTimeout(() => note.current?.commands.focus('end'), 60);
  };

  if (ask.body.kind !== 'questionnaire') return null;
  const { questions } = ask.body;
  const answered = questions.filter((q) => isAnswered(draft, q)).length;
  const ready = canSend(ask, draft);
  const branch = askBranch(ask);

  async function settle(skip: boolean) {
    const current = latest.current;
    if (busy.current || (!skip && !canSend(ask, current))) return;
    busy.current = true;
    setSending(true);
    try {
      const text = current.note.trim();
      setInbox(skip ? await api.askSkip(ask.id, text || null) : await api.askReply(ask.id, replyOf(ask, current)));
      dropDraft(ask.id);
      notify.success(skip ? 'Skipped' : 'Sent', deliveryNote(ask, who));
      onDone();
    } catch (e) {
      notify.error(skip ? 'Couldn’t skip the ask' : 'Couldn’t send the answer', e);
      // The ask may be gone meanwhile (answered in the terminal, the agent stopped): a fresh inbox drops it.
      void reloadInbox();
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  // ⌘↵ anywhere in the card sends; the note's editor sends it itself (and marks the key taken).
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !event.metaKey || event.key !== 'Enter') return;
    event.preventDefault();
    void settle(false);
  };

  return (
    // The card is part of its row's `li`: its clicks must not select or open the row again.
    <div
      data-ask-card
      role="group"
      aria-label={`${who} asks: ${ask.title}`}
      className="flex cursor-default flex-col gap-4 bg-plate-2 py-3.5 pr-3.5 pl-[3.25rem]"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="font-medium">{ask.title}</span>
          {branch && <span className="shrink-0 truncate font-mono text-[11.5px] text-faint">{branch}</span>}
        </p>
        {ask.context && <AskContext projectId={ask.projectId} text={ask.context} />}
      </div>

      {questions.map((q) => (
        <Question
          key={q.id}
          question={q}
          draft={draft}
          onPick={(label) => change(toggleChoice(latest.current, q, label))}
          onOther={(text) => change(setOther(latest.current, q, text))}
        />
      ))}

      {noteOpen && (
        <div className="max-h-48 min-h-16 overflow-y-auto rounded-control bg-panel px-3 py-2 shadow-[inset_0_0_0_1px_var(--color-border)]">
          <MarkdownEditor
            label="A note for the agent"
            placeholder="Anything the options don’t say."
            value={draft.note}
            onChange={(markdown) => change(setNote(latest.current, markdown))}
            onSubmit={() => void settle(false)}
            editorRef={note}
          />
        </div>
      )}

      <div className="flex items-center gap-2">
        {!noteOpen && (
          <Button variant="ghost" className="-ml-2.5" onClick={openNote}>
            <NotePencilIcon /> Add a note
          </Button>
        )}
        <span className="num text-xs text-faint">
          {answered} of {questions.length} answered
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Button
            disabled={sending}
            title="Tell the agent you won’t answer: it goes on without"
            onClick={() => void settle(true)}
          >
            Skip
          </Button>
          <Button
            variant="primary"
            disabled={!ready || sending}
            title={ready ? `Send the answers to ${who} (⌘↵)` : 'Pick an option or write a note first'}
            onClick={() => void settle(false)}
          >
            <PaperPlaneTiltIcon /> Send
          </Button>
        </span>
      </div>
    </div>
  );
}

/**
 * The agent’s context or a review’s prompt (Markdown, 14/22), two lines (or `lines`) unless opened: "More" shows when
 * there is more to read.
 */
export function AskContext({ projectId, text, lines = 2 }: { projectId: string; text: string; lines?: 1 | 2 }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const measure = () => {
      if (!open) setLong(element.scrollHeight > element.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [open, text, lines]);
  // One line keeps "More" on it, at its end; two put it under them.
  const oneLine = lines === 1;
  let layout = 'flex-col items-start gap-0.5';
  if (oneLine) layout = open ? 'items-end gap-2' : 'items-baseline gap-2';
  return (
    <div className={`flex min-w-0 ${layout}`}>
      <div
        ref={box}
        className={`chat-markdown min-w-0 text-muted ${oneLine ? 'flex-1' : 'w-full'} ${open ? '' : `${oneLine ? 'max-h-[22px]' : 'max-h-11'} overflow-hidden`}`}
      >
        <MarkdownPreview projectId={projectId} text={text} path="" onOpenFile={() => {}} inline />
      </div>
      {(long || open) && (
        <button
          type="button"
          aria-expanded={open}
          className="shrink-0 cursor-default text-xs text-faint hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Less' : 'More'}
        </button>
      )}
    </div>
  );
}

function Question({
  question: q,
  draft,
  onPick,
  onOther,
}: {
  question: AskQuestion;
  draft: AskDraft;
  onPick: (label: string) => void;
  onOther: (text: string) => void;
}) {
  const picked = draft.choices[q.id] ?? [];
  const id = `ask-q-${q.id}`;
  const other = draft.other[q.id] ?? '';
  // "Other…" opens on demand, and stays open while it holds text.
  const [otherOpen, setOtherOpen] = useState(() => other !== '');
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const openOther = () => {
    setOtherOpen(true);
    requestAnimationFrame(() => box.current?.querySelector<HTMLInputElement>('input')?.focus());
  };
  const closeOther = (refocus: boolean) => {
    if (other.trim() !== '') return;
    if (other !== '') onOther('');
    setOtherOpen(false);
    if (refocus) requestAnimationFrame(() => opener.current?.focus());
  };
  return (
    <div ref={box} role="group" aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <p id={id} className="flex min-w-0 items-baseline gap-2">
        {q.header && (
          <span className="shrink-0 rounded-chip bg-hover px-1.5 py-px text-[11px] font-medium text-faint">
            {q.header}
          </span>
        )}
        <span className="min-w-0">{q.text}</span>
        {q.multiple && <span className="shrink-0 text-xs text-faint">Any that apply</span>}
      </p>
      <div className="flex flex-wrap items-start gap-1.5">
        {q.options.map((option) => (
          <Option
            key={option.label}
            option={option}
            multiple={Boolean(q.multiple)}
            pressed={picked.includes(option.label)}
            onPick={() => {
              onPick(option.label);
              // On one choice the pick empties "Other…": it closes rather than stay open and blank.
              if (!q.multiple) setOtherOpen(false);
            }}
          />
        ))}
        {otherOpen ? (
          <Input
            aria-label={`Another answer to: ${q.text}`}
            placeholder={q.multiple ? 'Something else too…' : 'Your own answer…'}
            maxLength={2000}
            className="h-[30px] w-64 max-w-full min-w-0 text-[13px]"
            value={other}
            onChange={(e) => onOther(e.target.value)}
            onBlur={() => closeOther(false)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || other.trim() !== '') return;
              e.preventDefault();
              e.stopPropagation();
              closeOther(true);
            }}
          />
        ) : (
          <button
            ref={opener}
            type="button"
            aria-label={`Other answer to: ${q.text}`}
            onClick={openOther}
            className="h-[30px] cursor-default rounded-control px-2.5 text-[13px] text-muted transition-colors duration-[120ms] hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Other…
          </button>
        )}
      </div>
    </div>
  );
}

function Option({
  option,
  multiple,
  pressed,
  onPick,
}: {
  option: AskChoice;
  multiple: boolean;
  pressed: boolean;
  onPick: () => void;
}) {
  // The state reads without colour: a ticked box for "any that apply", a filled radio for one.
  let Mark = pressed ? RadioButtonIcon : CircleIcon;
  if (multiple) Mark = pressed ? CheckSquareIcon : SquareIcon;
  return (
    <button
      type="button"
      data-ask-option
      aria-pressed={pressed}
      onClick={onPick}
      className={`flex max-w-[22rem] min-w-0 press cursor-default items-start gap-2 rounded-control px-2.5 py-1.5 text-left text-[13px] transition-colors duration-[120ms] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
        pressed
          ? 'bg-accent-soft shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-accent)_50%,transparent)]'
          : 'bg-panel shadow-[inset_0_0_0_1px_var(--color-border-strong)] hover:bg-hover'
      }`}
    >
      <Mark
        aria-hidden
        variant={pressed && !multiple ? 'fill' : undefined}
        className={`mt-px size-4 shrink-0 ${pressed ? 'text-accent-text' : 'text-faint'}`}
      />
      <span className="flex min-w-0 flex-col">
        <span className="flex items-center gap-1.5">
          <span className="font-medium">{option.label}</span>
          {option.recommended && (
            <span className="rounded-chip bg-hover px-1 py-px text-[11px] text-muted">Recommended</span>
          )}
        </span>
        {option.description && (
          <span className={`text-xs ${pressed ? 'text-muted' : 'text-faint'}`}>{option.description}</span>
        )}
      </span>
    </button>
  );
}
