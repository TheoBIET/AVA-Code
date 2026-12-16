import { CaretRightIcon, CheckIcon, RobotIcon } from '@getnothing/icons';
import { useState } from 'react';

import { sendToAgent } from '@/lib/agentInput';
import { api, type PullComment, type PullDiscussion, type PullView, type ReviewThread } from '@/lib/api';
import { notify } from '@/lib/notify';
import { threadMessage } from '@/lib/pullReview';
import { projectOfPull, parsePullUrl } from '@/lib/pulls';
import { timeAgo } from '@/lib/time';

import { MarkdownEditor } from '../MarkdownEditor';
import { sendToAgentIn } from '../TerminalPane';
import { Button } from '../ui';

const VERDICTS: Record<string, { label: string; tone: string }> = {
  APPROVED: { label: 'approved', tone: 'text-success' },
  CHANGES_REQUESTED: { label: 'requested changes', tone: 'text-danger' },
  COMMENTED: { label: 'reviewed', tone: 'text-muted' },
};

/** One comment: who, when, and what they said (Markdown, read-only). */
export function CommentView({ comment }: { comment: PullComment }) {
  const verdict = comment.review ? VERDICTS[comment.review] : null;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <p className="flex items-center gap-1.5 text-xs">
        {comment.avatar ? (
          <img src={comment.avatar} alt="" className="size-4 rounded-full" />
        ) : (
          <span aria-hidden className="grid size-4 place-items-center rounded-full bg-hover text-[9px] text-muted">
            {comment.author.slice(0, 1).toUpperCase()}
          </span>
        )}
        <span className="font-medium text-foreground">{comment.mine ? 'You' : comment.author}</span>
        {verdict && <span className={verdict.tone}>{verdict.label}</span>}
        {comment.createdAt && <span className="text-faint">{timeAgo(comment.createdAt)}</span>}
      </p>
      <div className="pl-5.5 text-[13px]">
        <MarkdownEditor readOnly label={`${comment.author}’s comment`} value={comment.body} />
      </div>
    </div>
  );
}

/** The folder of the session on the pull request's branch: its project's, or the one whose repository it is. */
async function branchFolder(pull: PullView, projectId: string | null): Promise<string | null> {
  let id = projectId;
  if (!id) {
    const ref = parsePullUrl(pull.url);
    id = ref ? (projectOfPull(await api.listProjects(), ref)?.id ?? null) : null;
  }
  if (!id) return null;
  const { sessions } = await api.projectSessions(id);
  return sessions.find((s) => s.branch === pull.head && !s.missing)?.path ?? null;
}

/**
 * A thread to the agent that owns the branch: pasted at the prompt of its session's terminal or chat, as asks are.
 * With no agent open there, the thread is copied for the user to give it.
 */
export async function sendThreadToAgent(pull: PullView, projectId: string | null, thread: ReviewThread) {
  const text = threadMessage(pull, thread);
  try {
    const folder = await branchFolder(pull, projectId);
    if (folder && (sendToAgent(folder, text) || sendToAgentIn(folder, text))) {
      notify.success('Sent to the agent', `The thread is at the prompt of ${pull.head}’s agent.`);
      return;
    }
    await navigator.clipboard.writeText(text);
    notify.info(
      `No agent is open on ${pull.head}`,
      folder
        ? 'Open its session’s agent and paste: the thread is copied.'
        : 'The thread is copied, to paste to an agent.',
    );
  } catch (e) {
    notify.error('Couldn’t send the thread', e);
  }
}

/** A composer: a MarkdownEditor and its Send, ⌘Enter sends. */
export function Composer({
  label,
  placeholder,
  send,
  onCancel,
  sendLabel = 'Comment',
}: {
  label: string;
  placeholder: string;
  send: (body: string) => Promise<void>;
  onCancel?: () => void;
  sendLabel?: string;
}) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (!body.trim() || busy) return;
    setBusy(true);
    try {
      await send(body);
      setBody('');
    } catch (e) {
      notify.error('Couldn’t send the comment', e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-2 rounded-plate bg-panel px-3 py-2 shadow-[inset_0_0_0_1px_var(--color-border)]">
      <MarkdownEditor
        value={body}
        onChange={setBody}
        onSubmit={() => void submit()}
        label={label}
        placeholder={placeholder}
      />
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button variant="primary" disabled={!body.trim() || busy} onClick={() => void submit()}>
          {busy ? 'Sending…' : sendLabel}
        </Button>
      </div>
    </div>
  );
}

/**
 * A thread: its comments, Reply, Resolve (or Unresolve) and Send to agent. A resolved one shows folded, a line to
 * open it.
 */
export function ThreadCard({
  pull,
  projectId,
  thread,
  onDiscussion,
}: {
  pull: PullView;
  projectId: string | null;
  thread: ReviewThread;
  onDiscussion: (next: PullDiscussion) => void;
}) {
  const [open, setOpen] = useState(!thread.resolved);
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const first = thread.comments[0];

  async function resolve() {
    setBusy(true);
    try {
      onDiscussion(await api.pullThreadResolve(pull.url, thread.id, !thread.resolved));
    } catch (e) {
      notify.error(thread.resolved ? 'Couldn’t open the thread again' : 'Couldn’t resolve the thread', e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      aria-label={`Thread by ${first?.author ?? 'someone'}`}
      className="flex flex-col gap-2 rounded-plate bg-panel px-3 py-2 font-sans shadow-[inset_0_0_0_1px_var(--color-border)]"
    >
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex items-center gap-1.5 text-left text-xs text-muted hover:text-foreground"
        >
          <CaretRightIcon className="size-3" />
          <span className="text-success">Resolved</span>
          <span className="truncate">
            {first ? `${first.author}: ${first.body.split('\n')[0]}` : ''} · {thread.comments.length}{' '}
            {thread.comments.length === 1 ? 'comment' : 'comments'}
          </span>
        </button>
      ) : (
        <>
          {thread.outdated && <p className="text-xs text-warning">Outdated: the lines changed since.</p>}
          {thread.comments.map((c) => (
            <CommentView key={c.id} comment={c} />
          ))}
          {replying ? (
            <Composer
              label="Reply"
              placeholder="Reply…"
              sendLabel="Reply"
              onCancel={() => setReplying(false)}
              send={async (body) => {
                onDiscussion(await api.pullThreadReply(pull.url, thread.id, body));
                setReplying(false);
              }}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button variant="ghost" onClick={() => setReplying(true)}>
                Reply
              </Button>
              {thread.resolvable && (
                <Button variant="ghost" disabled={busy} onClick={() => void resolve()}>
                  <CheckIcon /> {thread.resolved ? 'Unresolve' : 'Resolve'}
                </Button>
              )}
              <span className="flex-1" />
              <Button
                variant="ghost"
                title={`Paste this thread at the prompt of the agent working on ${pull.head}`}
                onClick={() => void sendThreadToAgent(pull, projectId, thread)}
              >
                <RobotIcon /> Send to agent
              </Button>
            </div>
          )}
        </>
      )}
    </article>
  );
}
