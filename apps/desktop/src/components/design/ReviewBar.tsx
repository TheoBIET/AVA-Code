import { ChatCircleIcon, NotePencilIcon, PaperPlaneTiltIcon, StarIcon, XIcon } from '@getnothing/icons';
import type { Editor } from '@tiptap/react';
import { useId, useRef, useState } from 'react';

import { type AgentKind, type Ask, api } from '@/lib/api';
import { deliveryNote, draftOf, dropDraft, keepDraft, setNote as withNote } from '@/lib/asks';
import { canSendReview, closeReview, reviewComments, reviewPicks, yourWords } from '@/lib/design/reviewAsk';
import type { Canvas } from '@/lib/design/types';
import { reloadInbox, setInbox } from '@/lib/inbox';
import { notify } from '@/lib/notify';
import type { Rect } from '@/lib/placement';

import { AgentMark, type MarkBot } from '../AgentMark';
import { AskContext } from '../AskCard';
import { rectOf } from '../Floating';
import { MarkdownEditor } from '../MarkdownEditor';
import { Button, IconButton } from '../ui';
import { MenuRow, Popover } from './Popover';

/** An open review ask of the canvas's root, as the inbox has it: the ask and who asks. */
export type ReviewAskView = {
  ask: Ask;
  who: string;
  agent: AgentKind | null;
  bot: MarkBot | null;
  /** Deferred in the inbox: it still shows when opened, but the canvas does not offer it. */
  snoozed: boolean;
};

type Open = { what: 'comments' | 'note'; anchor: Rect; button: HTMLElement };

/** The first line of a comment, for the list. */
const firstLine = (body: string) => body.split('\n').find((l) => l.trim() !== '') ?? '';

/**
 * An agent's review ask over the canvas, top centre (the toolbar owns the bottom): who asks and what, the prompt, a chip
 * per asked section with the frame starred in it (a click fits it), the comments you made since the ask (a click opens
 * the thread), a note, then Skip or Send review. The picks are read from the canvas when it is sent; `flush` waits
 * for the edits still on their way (a star just clicked) and gives the newest canvas. A comment still being written or
 * saved (`commenting`) holds Send back: it would not go with the review. Why Send is off is written under the bar.
 */
export function ReviewBar({
  ask,
  who,
  agent,
  bot,
  canvas,
  top,
  compact = false,
  commenting = false,
  flush,
  onFitSection,
  onOpenComment,
  onClose,
}: {
  ask: Ask;
  /** The asker's name. */
  who: string;
  agent: AgentKind | null;
  bot: MarkBot | null;
  canvas: Canvas;
  /** Its distance from the canvas's top, in pixels: under the server bar when they would overlap. */
  top: number;
  /** Under the server bar, on a narrow canvas: the prompt on one line, the actions on the chip row. */
  compact?: boolean;
  /** A comment is open in its composer, or sent and not saved yet. */
  commenting?: boolean;
  flush: () => Promise<Canvas>;
  onFitSection: (id: string) => void;
  onOpenComment: (id: string) => void;
  onClose: () => void;
}) {
  // The note is the ask's draft: closing the bar or leaving the view keeps it, until the review is sent or skipped.
  const [note, setNoteState] = useState(() => draftOf(ask.id).note);
  const [open, setOpen] = useState<Open | null>(null);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const editor = useRef<Editor | null>(null);
  const reasonId = useId();
  const commentsHintId = useId();
  if (ask.body.kind !== 'review') return null;
  const { page, sections, sectionNames, prompt } = ask.body;
  const picks = reviewPicks(canvas, page, sections);
  // The asked sections no longer on the canvas, by the names they had: Send is refused while one is gone.
  const gone = sections.flatMap((id, i) =>
    picks.some((p) => p.section.id === id) ? [] : [{ id, name: sectionNames?.[i] ?? id }],
  );
  const comments = reviewComments(canvas, sections, ask.at);
  const ready = gone.length === 0 && !commenting && canSendReview(picks, note, comments.length);
  const frameName = (id: string) =>
    canvas.pages.flatMap((p) => p.frames).find((f) => f.id === id)?.name ?? 'A frame that is gone';

  const setNote = (text: string) => {
    keepDraft(ask.id, withNote(draftOf(ask.id), text));
    setNoteState(text);
  };
  const toggle = (what: Open['what'], button: HTMLElement) => {
    const opening = open?.what !== what;
    setOpen(opening ? { what, anchor: rectOf(button), button } : null);
    // The note takes the caret as it opens.
    if (opening && what === 'note') window.setTimeout(() => editor.current?.commands.focus('end'), 60);
  };

  async function settle(skip: boolean) {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setOpen(null);
    try {
      const text = note.trim();
      if (skip) setInbox(await api.askSkip(ask.id, text || null));
      else {
        // The newest canvas: a star or a comment just made is in it.
        const latest = await flush();
        const ids = reviewComments(latest, sections, ask.at).map((c) => c.id);
        setInbox(await api.askReply(ask.id, { kind: 'review', comments: ids, ...(text ? { note: text } : {}) }));
      }
      dropDraft(ask.id);
      closeReview(ask.id);
      notify.success(skip ? 'Review skipped' : 'Review sent', deliveryNote(ask, who));
    } catch (e) {
      notify.error(skip ? 'Couldn’t skip the review' : 'Couldn’t send the review', e);
      // The ask may be gone meanwhile: a fresh inbox takes the bar away with it.
      void reloadInbox();
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  const noted = note.trim() !== '';
  let sendTitle = 'Star a frame, comment on one or write a note first';
  if (gone.length > 0)
    sendTitle = `${gone.map((g) => g.name).join(', ')} ${gone.length === 1 ? 'isn’t' : 'aren’t'} on the canvas anymore: skip this review, or ask the agent for a new one`;
  else if (commenting) sendTitle = 'Finish your comment first: it goes with the review once saved';
  else if (ready)
    sendTitle = `Send ${who} the picks, your ${comments.length === 1 ? 'comment' : 'comments'} and the note`;
  return (
    <div
      role="region"
      aria-label={`${who} asks for a review`}
      data-command-scope="designOverlay"
      data-review-bar
      className="glass absolute left-1/2 z-20 flex w-[min(720px,calc(100%-16px))] -translate-x-1/2 animate-lift flex-col gap-2 rounded-glass px-3 pt-2.5 pb-2 text-[13px] glass-strong"
      style={{ top }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex min-w-0 items-center gap-2">
        <AgentMark kind={agent} bot={bot} state="waiting" size={20} ring="var(--color-glass-ring)" />
        {/* Narrow, both give way, the lead first: the title says what to look at. */}
        <p className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="min-w-0 shrink-[3] truncate text-muted">{who} asks for a review</span>
          <span className="min-w-0 truncate font-medium" title={ask.title}>
            {ask.title}
          </span>
        </p>
        <IconButton label="Close: the ask stays in the inbox" size="sm" className="-mr-1 shrink-0" onClick={onClose}>
          <XIcon />
        </IconButton>
      </div>

      {prompt && (
        <div className="pl-7">
          <AskContext projectId={ask.projectId} text={prompt} lines={compact ? 1 : 2} />
        </div>
      )}

      {/* The actions go under the chips when the bar is too narrow for both on one line. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-2">
        <div
          className={`flex min-w-0 flex-1 basis-56 items-center gap-1.5 pl-7 ${compact ? 'overflow-hidden' : 'flex-wrap'}`}
        >
          {gone.map(({ id, name }) => (
            <span
              key={id}
              title={`${name} isn’t on the canvas anymore: skip this review, or ask the agent for a new one`}
              className="flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-chip bg-danger/10 px-2"
            >
              <span className="truncate font-medium">{name}</span>
              <span className="shrink-0 text-danger">Removed</span>
            </span>
          ))}
          {picks.map(({ section, frame }) => (
            <button
              key={section.id}
              type="button"
              title={frame ? `${section.name}: ${frame.name} is starred` : `${section.name}: star the frame you pick`}
              onClick={() => onFitSection(section.id)}
              className="flex h-7 max-w-full min-w-0 press cursor-default items-center gap-1.5 rounded-chip bg-hover px-2 transition-colors duration-[120ms] hover:bg-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span className="truncate font-medium">{section.name}</span>
              {frame ? (
                <span className="flex min-w-0 items-center gap-1">
                  <StarIcon variant="fill" aria-label="Starred" className="size-3.5 shrink-0 text-accent-text" />
                  <span className="truncate">{frame.name}</span>
                </span>
              ) : (
                <span className="shrink-0 text-warning">Pick one</span>
              )}
            </button>
          ))}
          <Button
            variant="ghost"
            className="min-w-0"
            disabled={comments.length === 0}
            aria-expanded={open?.what === 'comments'}
            aria-describedby={comments.length === 0 ? commentsHintId : undefined}
            title={
              comments.length === 0
                ? 'Comment on the frames (C): what you write now goes with the review'
                : 'The comments that go with the review'
            }
            onClick={(e) => toggle('comments', e.currentTarget)}
          >
            <ChatCircleIcon />
            <span className="num">
              {comments.length === 0 && 'No comments'}
              {comments.length === 1 && '1 comment'}
              {comments.length > 1 && `${comments.length} comments`}
            </span>
          </Button>
          <span id={commentsHintId} className="sr-only">
            Comment on the frames (C): what you write now goes with the review.
          </span>
        </div>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 self-start">
          <Button
            variant="ghost"
            aria-expanded={open?.what === 'note'}
            aria-label={compact ? 'Note' : undefined}
            title="A note for the agent"
            className={noted ? 'text-foreground' : ''}
            onClick={(e) => toggle('note', e.currentTarget)}
          >
            <NotePencilIcon /> {!compact && 'Note'}
            {noted && <span role="img" aria-label="written" className="size-1.5 rounded-full bg-accent" />}
          </Button>
          <Button
            disabled={sending}
            title="Tell the agent you won’t review: it goes on without"
            onClick={() => void settle(true)}
          >
            Skip
          </Button>
          <Button
            variant="primary"
            disabled={!ready || sending}
            title={sendTitle}
            aria-describedby={ready ? undefined : reasonId}
            onClick={() => void settle(false)}
          >
            <PaperPlaneTiltIcon /> Send review
          </Button>
        </span>
      </div>
      {/* Why Send is off, for everyone (a disabled button's title reaches no keyboard); compact, for readers only. */}
      {!ready && (
        <p id={reasonId} className={compact ? 'sr-only' : 'truncate pl-7 text-xs text-faint'}>
          {sendTitle}.
        </p>
      )}

      {open?.what === 'comments' && (
        <Popover
          anchor={open.anchor}
          button={open.button}
          label="The comments of the review"
          side="bottom"
          className="w-96 max-w-[calc(100vw-16px)]"
          onClose={() => setOpen(null)}
        >
          {comments.map((c) => (
            <MenuRow
              key={c.id}
              label={frameName(c.frame)}
              hint={firstLine(yourWords(c))}
              icon={ChatCircleIcon}
              onSelect={() => {
                setOpen(null);
                onOpenComment(c.id);
              }}
            />
          ))}
        </Popover>
      )}
      {open?.what === 'note' && (
        <Popover
          anchor={open.anchor}
          button={open.button}
          label="A note for the agent"
          side="bottom"
          role="dialog"
          className="w-96 max-w-[calc(100vw-16px)]"
          onClose={() => setOpen(null)}
        >
          <div className="max-h-56 min-h-20 overflow-y-auto rounded-control bg-panel px-3 py-2 shadow-[inset_0_0_0_1px_var(--color-border)]">
            <MarkdownEditor
              label="A note for the agent"
              placeholder="What the picks and the comments don’t say."
              value={note}
              onChange={setNote}
              onSubmit={() => {
                if (ready) void settle(false);
              }}
              editorRef={editor}
            />
          </div>
          <p className="px-1.5 pt-1.5 pb-0.5 text-xs text-faint">⌘↵ sends the review</p>
        </Popover>
      )}
    </div>
  );
}
