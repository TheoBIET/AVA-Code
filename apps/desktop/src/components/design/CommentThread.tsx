import {
  ArrowCounterClockwiseIcon,
  CameraIcon,
  CheckCircleIcon,
  SparkleIcon,
  TrashIcon,
  XIcon,
} from '@getnothing/icons';
import { useState } from 'react';

import type { Point, Size } from '@/lib/design/geometry';
import type { Comment, Frame } from '@/lib/design/types';
import { timeAgo } from '@/lib/time';

import { MarkdownEditor } from '../MarkdownEditor';
import { Button, IconButton } from '../ui';
import { CanvasCard, CaptureThumb } from './CommentComposer';

/** One message of the thread: who, when, and the Markdown, read only. */
function Message({ author, at, body }: { author: string; at: number; body: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <p className="flex items-baseline gap-1.5 text-[12px]">
        <span className="font-medium">{author === 'you' ? 'You' : author}</span>
        <span className="text-faint">{timeAgo(new Date(at).toISOString())}</span>
      </p>
      <div className="text-[13px] [&_.tiptap]:text-[13px] [&_.tiptap]:leading-[19px]">
        <MarkdownEditor label={`${author}’s comment`} value={body} readOnly />
      </div>
    </div>
  );
}

/**
 * A comment's thread, opened from its pin: the element and its capture, the comment and its replies, a reply box
 * (`MarkdownEditor`, ⌘↵), Resolve or Reopen, Delete, "Capture after" (a proof whose before is the comment's capture)
 * and "Ask an agent" about it.
 */
export function CommentThread({
  projectId,
  root,
  comment,
  number,
  frame,
  gone,
  live,
  at,
  viewport,
  element = null,
  onReply,
  onResolve,
  onDelete,
  onCaptureAfter,
  onAsk,
  onClose,
}: {
  projectId: string;
  root: string;
  comment: Comment;
  number: number;
  frame: Frame | undefined;
  /** The frame agent no longer finds the element. */
  gone: boolean;
  /** Its frame's page is live: it can be captured again. */
  live: boolean;
  at: Point;
  viewport: Size;
  /** Its element's size on screen, when its pin is shown: the thread keeps off it. */
  element?: Size | null;
  onReply: (body: string) => void;
  onResolve: (resolved: boolean) => void;
  onDelete: () => void;
  onCaptureAfter: () => void;
  onAsk: (ask: string) => void;
  onClose: () => void;
}) {
  const [reply, setReply] = useState('');
  const [asking, setAsking] = useState(false);
  const [ask, setAsk] = useState('');
  const resolved = comment.resolved === true;
  const send = () => {
    if (!reply.trim()) return;
    onReply(reply);
    setReply('');
  };
  const askNow = () => {
    if (!ask.trim()) return;
    onAsk(ask);
    setAsk('');
    setAsking(false);
  };
  const what = comment.anchor ? (comment.anchor.component ?? comment.anchor.path) : 'the whole frame';
  let afterHint = 'Capture the element again: a before/after proof';
  if (!comment.capture) afterHint = 'This comment has no capture to compare with';
  else if (!live) afterHint = 'Bring the frame into view to capture it';
  return (
    <CanvasCard at={at} viewport={viewport} label={`Comment ${number}`} onClose={onClose} width={340} element={element}>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border pr-1.5 pl-3">
        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-accent text-[11px] font-semibold text-on-accent">
          {number}
        </span>
        <p className="min-w-0 flex-1 truncate pl-1 text-[12px] text-muted" title={comment.anchor?.path}>
          {frame?.name ?? 'A removed frame'} › <span className="text-foreground">{what}</span>
        </p>
        <IconButton
          size="sm"
          label={resolved ? 'Reopen' : 'Resolve'}
          onClick={() => onResolve(!resolved)}
          className={resolved ? '' : 'hover:text-success'}
        >
          {resolved ? <ArrowCounterClockwiseIcon /> : <CheckCircleIcon />}
        </IconButton>
        <IconButton size="sm" label="Delete the comment" className="hover:text-danger" onClick={onDelete}>
          <TrashIcon />
        </IconButton>
        <IconButton size="sm" label="Close" onClick={onClose}>
          <XIcon />
        </IconButton>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-3">
        {gone && (
          <p role="status" className="rounded-control bg-warning/10 px-2 py-1 text-[12px] text-warning">
            The element is no longer on the page: the pin shows where it was.
          </p>
        )}
        {comment.capture && <CaptureThumb projectId={projectId} root={root} file={comment.capture} />}
        <Message author={comment.author} at={comment.at} body={comment.body} />
        {comment.replies.map((r) => (
          <Message key={r.id} author={r.author} at={r.at} body={r.body} />
        ))}
        {resolved && <p className="text-[12px] text-faint">Resolved.</p>}
      </div>
      <div className="flex shrink-0 flex-col gap-2 border-t border-border p-3">
        {asking ? (
          <>
            <div className="min-h-12 rounded-control bg-panel px-2.5 py-1.5 shadow-[inset_0_0_0_1px_var(--color-border)] focus-within:shadow-[inset_0_0_0_1px_var(--color-accent)]">
              <MarkdownEditor
                label="What to ask the agent"
                placeholder="Make this change, then capture the after"
                value={ask}
                onChange={setAsk}
                onSubmit={askNow}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setAsking(false)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!ask.trim()} onClick={askNow}>
                <SparkleIcon />
                Ask
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="min-h-9 rounded-control bg-panel px-2.5 py-1.5 shadow-[inset_0_0_0_1px_var(--color-border)] focus-within:shadow-[inset_0_0_0_1px_var(--color-accent)]">
              <MarkdownEditor label="Reply" placeholder="Reply…" value={reply} onChange={setReply} onSubmit={send} />
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                disabled={!comment.capture || !comment.anchor || !live}
                title={afterHint}
                onClick={onCaptureAfter}
              >
                <CameraIcon />
                Capture after
              </Button>
              <Button variant="ghost" onClick={() => setAsking(true)}>
                <SparkleIcon />
                Ask an agent
              </Button>
              <Button variant="primary" className="ml-auto" disabled={!reply.trim()} onClick={send}>
                Reply
              </Button>
            </div>
          </>
        )}
      </div>
    </CanvasCard>
  );
}
