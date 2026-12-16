import {
  ArrowSquareOutIcon,
  CaretDownIcon,
  ChatCenteredTextIcon,
  CheckIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  XIcon,
} from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { api, errorMessage, type PullView } from '@/lib/api';
import { usePulls } from '@/lib/ci';
import { openExternal } from '@/lib/externalLinks';
import { notify } from '@/lib/notify';
import { closePull, isMergeRequestUrl, useShownPull } from '@/lib/pulls';
import { timeAgo } from '@/lib/time';

import { CiChecks } from './CiStatus';
import { GitHubMark } from './GitHubMark';
import { GitLabMark } from './GitLabMark';
import { MarkdownEditor } from './MarkdownEditor';
import { useOverlay } from './Overlay';
import { SkeletonList } from './Skeleton';
import { Button, IconButton } from './ui';

const METHOD_LABELS: Record<string, string> = {
  squash: 'Squash and merge',
  merge: 'Merge',
  rebase: 'Rebase and merge',
};

const STATES: Record<PullView['state'] | 'draft', { label: string; tone: string }> = {
  open: { label: 'Open', tone: 'bg-success/12 text-success' },
  draft: { label: 'Draft', tone: 'bg-hover text-muted' },
  merged: { label: 'Merged', tone: 'bg-accent/14 text-accent-text' },
  closed: { label: 'Closed', tone: 'bg-danger/12 text-danger' },
};

const DECISIONS: Record<string, { label: string; tone: string }> = {
  APPROVED: { label: 'Approved', tone: 'text-success' },
  CHANGES_REQUESTED: { label: 'Changes requested', tone: 'text-danger' },
  REVIEW_REQUIRED: { label: 'Review required', tone: 'text-warning' },
};

const REVIEW_WORDS: Record<string, { label: string; tone: string }> = {
  APPROVED: { label: 'approved', tone: 'text-success' },
  CHANGES_REQUESTED: { label: 'requested changes', tone: 'text-danger' },
  COMMENTED: { label: 'commented', tone: 'text-muted' },
  DISMISSED: { label: 'was dismissed', tone: 'text-faint' },
};

/** What the provider calls it, and where it lives. */
function words(pull: PullView) {
  return pull.provider === 'gitlab'
    ? { noun: 'merge request', site: 'GitLab', ref: `!${pull.number}` }
    : { noun: 'pull request', site: 'GitHub', ref: `#${pull.number}` };
}

/** What Merge does when the pull request has a queue: GitHub's merge queue, GitLab's merge train, or auto-merge. */
function queueWords(pull: PullView) {
  if (pull.provider !== 'gitlab') {
    return { button: 'Add to merge queue', waiting: 'It is in the merge queue.', done: 'In the merge queue' };
  }
  return pull.mergeTrain
    ? { button: 'Add to merge train', waiting: 'It is on the merge train.', done: 'On the merge train' }
    : {
        button: 'Merge when pipeline succeeds',
        waiting: 'It merges once its pipeline passes.',
        done: 'Merges once the pipeline passes',
      };
}

/** Why the review buttons wait, or null when they can be used. */
export function reviewBlocked(pull: PullView): string | null {
  if (pull.state !== 'open') return `This ${words(pull).noun} is ${pull.state}.`;
  // GitLab leaves an author's approval to the project's settings: it answers itself.
  if (pull.mine && pull.provider !== 'gitlab') {
    return 'You opened it: GitHub does not let its author approve it or request changes.';
  }
  return null;
}

/** Why merging waits, or null. */
export function mergeBlocked(pull: PullView): string | null {
  if (pull.state !== 'open') return `This ${words(pull).noun} is ${pull.state}.`;
  if (pull.draft) return `It is a draft: mark it ready on ${words(pull).site} first.`;
  if (pull.inMergeQueue) return queueWords(pull).waiting;
  if (pull.mergeable === 'CONFLICTING') return 'It conflicts with its base: resolve the conflicts first.';
  if (!pull.mergeQueue && pull.mergeMethods.length === 0) return 'The repository allows no merge method.';
  return null;
}

/**
 * A GitHub pull request or a GitLab merge request in AVA, over the view on screen (`openPull`): its state, branches and
 * size, then Approve, Request changes (a comment in a MarkdownEditor) and Merge in its header, through `gh` or GitLab's
 * API; Merge says "Add to merge queue" when its base has one (GitLab: "Add to merge train", or "Merge when pipeline
 * succeeds" while its pipeline runs). Its reviews, checks (the pipeline's jobs) and description below.
 */
export function PullRequestDialog() {
  const shown = useShownPull();
  if (!shown) return null;
  return <PullDialog key={shown.url} url={shown.url} />;
}

function PullDialog({ url }: { url: string }) {
  const [pull, setPull] = useState<PullView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'approve' | 'requestChanges' | 'merge' | null>(null);
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState('');
  const [method, setMethod] = useState<string | null>(null);
  const { openMenu, confirm } = useOverlay();
  const ci = usePulls().find((p) => p.url === pull?.url) ?? null;

  useEffect(() => {
    let live = true;
    api.pullView(url).then(
      (view) => live && setPull(view),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [url]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) closePull();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function review(verdict: 'approve' | 'requestChanges') {
    if (!pull) return;
    setBusy(verdict);
    try {
      const next = await api.pullReview(pull.url, verdict, verdict === 'requestChanges' ? comment : '');
      setPull(next);
      setAsking(false);
      setComment('');
      notify.success(
        verdict === 'approve' ? 'Approved' : 'Changes requested',
        `${words(pull).ref} in ${pull.owner}/${pull.repo}`,
      );
    } catch (e) {
      notify.error(verdict === 'approve' ? 'Couldn’t approve' : 'Couldn’t request changes', e, {
        retry: () => review(verdict),
      });
    } finally {
      setBusy(null);
    }
  }

  const chosen = pull ? (method ?? pull.mergeMethods[0] ?? 'squash') : 'squash';

  async function merge() {
    if (!pull) return;
    const queue = pull.mergeQueue;
    const { ref, site } = words(pull);
    const queued = queueWords(pull);
    const ok = await confirm({
      title: queue ? `${queued.button}: ${ref}?` : `${METHOD_LABELS[chosen]} ${ref}?`,
      body: queue
        ? `${site} merges it into ${pull.base} once ${pull.mergeTrain || pull.provider === 'github' ? 'the queue’s checks pass' : 'its pipeline passes'}.`
        : `Its ${pull.head} branch goes into ${pull.base} now.`,
      confirmLabel: queue ? queued.button : (METHOD_LABELS[chosen] ?? 'Merge'),
    });
    if (!ok) return;
    setBusy('merge');
    try {
      const next = await api.pullMerge(pull.url, chosen);
      setPull(next);
      notify.success(queue ? queued.done : 'Merged', `${ref} into ${pull.base}`);
    } catch (e) {
      notify.error(queue ? `Couldn’t ${queued.button.toLowerCase()}` : 'Couldn’t merge', e, { retry: merge });
    } finally {
      setBusy(null);
    }
  }

  const reviewWait = pull ? reviewBlocked(pull) : null;
  const mergeLabel = pull?.mergeQueue ? queueWords(pull).button : (METHOD_LABELS[chosen] ?? 'Merge');
  const gitlab = pull ? pull.provider === 'gitlab' : isMergeRequestUrl(url);
  const mergeWait = pull ? mergeBlocked(pull) : null;
  const state = pull ? STATES[pull.draft && pull.state === 'open' ? 'draft' : pull.state] : null;
  const decision = pull?.reviewDecision ? DECISIONS[pull.reviewDecision] : null;

  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && closePull()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pull-title"
        className="relative flex max-h-[88vh] w-full max-w-3xl animate-sheet flex-col rounded-sheet bg-panel shadow-[inset_0_0_0_1px_var(--color-border-strong),0_24px_60px_-20px_var(--ava-glass-depth)]"
      >
        <header className="flex flex-col gap-3 px-5 pt-4 pb-4">
          <div className="flex items-center gap-2 text-xs text-muted">
            {gitlab ? <GitLabMark className="size-3.5" /> : <GitHubMark className="size-3.5" />}
            <span className="font-mono text-[11.5px]">
              {pull
                ? `${pull.owner}/${pull.repo}`
                : url
                    .replace(/^https:\/\/(github\.com\/)?/, '')
                    .replace(/\/pull\/.*/, '')
                    .replace(/\/-\/merge_requests\/.*/, '')}
            </span>
            <span className="flex-1" />
            <IconButton
              label={gitlab ? 'Open on GitLab' : 'Open on GitHub'}
              onClick={() => void openExternal(pull?.url ?? url)}
            >
              <ArrowSquareOutIcon />
            </IconButton>
            <IconButton label="Close (Escape)" onClick={closePull}>
              <XIcon />
            </IconButton>
          </div>
          {error && <p className="text-danger">{error}</p>}
          {!pull && !error && <SkeletonList rows={2} label={`Reading the ${gitlab ? 'merge' : 'pull'} request`} />}
          {pull && state && (
            <>
              <div className="flex min-w-0 flex-col gap-1.5">
                <h2 id="pull-title" className="text-title font-semibold text-foreground">
                  {pull.title} <span className="font-normal text-faint">{words(pull).ref}</span>
                </h2>
                <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  <span className={`inline-flex h-5 items-center gap-1 rounded-chip px-1.5 font-medium ${state.tone}`}>
                    {pull.state === 'merged' ? (
                      <GitMergeIcon className="size-3" />
                    ) : (
                      <GitPullRequestIcon className="size-3" />
                    )}
                    {state.label}
                  </span>
                  <span>
                    <span className="font-medium text-foreground">{pull.author}</span>
                    {pull.createdAt && ` opened ${timeAgo(pull.createdAt)}`}
                  </span>
                  <span className="truncate font-mono text-[11.5px]">
                    {pull.head} → {pull.base}
                  </span>
                  <span className="num">
                    <span className="text-success">+{pull.additions}</span>{' '}
                    <span className="text-danger">−{pull.deletions}</span> · {pull.changedFiles}{' '}
                    {pull.changedFiles === 1 ? 'file' : 'files'}
                  </span>
                </p>
              </div>
              {pull.state === 'open' && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      disabled={reviewWait !== null || busy !== null}
                      aria-pressed={asking}
                      onClick={() => setAsking(!asking)}
                    >
                      <ChatCenteredTextIcon /> Request changes
                    </Button>
                    <Button disabled={reviewWait !== null || busy !== null} onClick={() => void review('approve')}>
                      <CheckIcon /> {busy === 'approve' ? 'Approving…' : 'Approve'}
                    </Button>
                    <span className="flex-1" />
                    <div className="flex">
                      <Button
                        variant="primary"
                        disabled={mergeWait !== null || busy !== null}
                        onClick={() => void merge()}
                        className={!pull.mergeQueue && pull.mergeMethods.length > 1 ? 'rounded-r-none' : ''}
                      >
                        <GitMergeIcon />
                        {busy === 'merge' ? 'Merging…' : mergeLabel}
                      </Button>
                      {!pull.mergeQueue && pull.mergeMethods.length > 1 && (
                        <IconButton
                          label="How to merge"
                          variant="primary"
                          disabled={mergeWait !== null || busy !== null}
                          className="rounded-l-none border-l border-on-accent/25"
                          onClick={(event) =>
                            openMenu(
                              event,
                              pull.mergeMethods.map((m) => ({
                                label: METHOD_LABELS[m] ?? m,
                                checked: m === chosen,
                                onSelect: () => setMethod(m),
                              })),
                            )
                          }
                        >
                          <CaretDownIcon />
                        </IconButton>
                      )}
                    </div>
                  </div>
                  {(reviewWait ?? mergeWait) && (
                    <p className="text-xs text-faint">
                      {[reviewWait, mergeWait].filter((w, i, all) => w && all.indexOf(w) === i).join(' ')}
                    </p>
                  )}
                </div>
              )}
              {asking && (
                <div className="flex flex-col gap-2 rounded-plate bg-panel px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-border)]">
                  <MarkdownEditor
                    value={comment}
                    onChange={setComment}
                    label="What to change"
                    placeholder="What should change before it merges?"
                  />
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={() => setAsking(false)}>
                      Cancel
                    </Button>
                    <Button
                      variant="danger"
                      disabled={!comment.trim() || busy !== null}
                      onClick={() => void review('requestChanges')}
                    >
                      {busy === 'requestChanges' ? 'Sending…' : 'Request changes'}
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </header>
        {pull && (
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto border-t border-border px-5 pt-4 pb-5">
            <section className="flex flex-col gap-1.5">
              <h3 className="text-xs text-muted">
                Reviews
                {decision && <span className={`ml-2 font-medium ${decision.tone}`}>{decision.label}</span>}
              </h3>
              {pull.reviews.length === 0 && pull.requested.length === 0 && <p className="text-muted">No review yet.</p>}
              <ul className="flex flex-col gap-1">
                {pull.reviews.map((r) => {
                  const word = REVIEW_WORDS[r.state] ?? { label: r.state.toLowerCase(), tone: 'text-muted' };
                  return (
                    <li key={r.author} className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground">{r.author}</span>
                      <span className={word.tone}>{word.label}</span>
                      {r.submittedAt && <span className="text-faint">{timeAgo(r.submittedAt)}</span>}
                    </li>
                  );
                })}
                {pull.requested.map((who) => (
                  <li key={`asked:${who}`} className="flex items-center gap-1.5">
                    <span className="font-medium text-foreground">{who === pull.viewer ? 'You' : who}</span>
                    <span className="text-faint">review requested</span>
                  </li>
                ))}
              </ul>
            </section>
            {ci && (
              <section>
                <CiChecks
                  pull={ci}
                  ready={ci.state === 'passing' && pull.state === 'open' && pull.reviewDecision !== 'CHANGES_REQUESTED'}
                />
              </section>
            )}
            <section className="flex flex-col gap-1.5">
              <h3 className="text-xs text-muted">Description</h3>
              {pull.body.trim() ? (
                <MarkdownEditor readOnly label={`The ${words(pull).noun}’s description`} value={pull.body} />
              ) : (
                <p className="text-muted">No description.</p>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
