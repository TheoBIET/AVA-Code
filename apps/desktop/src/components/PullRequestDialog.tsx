import {
  ArrowSquareOutIcon,
  CaretDownIcon,
  ChatCenteredTextIcon,
  CheckIcon,
  DotsThreeIcon,
  FilesIcon,
  GitCommitIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  ListChecksIcon,
  PulseIcon,
  TrashIcon,
  XIcon,
} from '@getnothing/icons';
import { useEffect, useState } from 'react';

import {
  api,
  errorMessage,
  type MergeOptions,
  type PullComment,
  type PullCommit,
  type PullDiscussion,
  type PullFiles,
  type PullView,
  type ReviewThread,
} from '@/lib/api';
import { usePulls } from '@/lib/ci';
import { openExternal } from '@/lib/externalLinks';
import { notify } from '@/lib/notify';
import { openThreads } from '@/lib/pullReview';
import { closePull, isMergeRequestUrl, useShownPull } from '@/lib/pulls';
import { timeAgo } from '@/lib/time';

import { CiChecks } from './CiStatus';
import { GitHubMark } from './GitHubMark';
import { GitLabMark } from './GitLabMark';
import { MarkdownEditor } from './MarkdownEditor';
import { useOverlay } from './Overlay';
import { PullFilesTab } from './pull/PullFiles';
import { MergePanel, METHOD_LABELS } from './pull/PullMerge';
import { PullPipelinesTab } from './pull/PullPipelines';
import { CommentView, Composer, ThreadCard } from './pull/PullThread';
import { SkeletonList } from './Skeleton';
import { Tabs } from './Tabs';
import { Button, IconButton } from './ui';

type Tab = 'overview' | 'files' | 'commits' | 'pipelines';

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
  if (pull.draft) return 'It is a draft: mark it ready for review first.';
  if (pull.inMergeQueue) return queueWords(pull).waiting;
  if (pull.autoMerge) return 'Auto-merge is on: it merges by itself once its checks pass.';
  if (pull.mergeable === 'CONFLICTING') return 'It conflicts with its base: resolve the conflicts first.';
  if (!pull.mergeQueue && pull.mergeMethods.length === 0) return 'The repository allows no merge method.';
  return null;
}

/**
 * A GitHub pull request or a GitLab merge request in AVA, over the view on screen (`openPull`). Its header: state,
 * branches and size, Approve, Request changes, Ready for review (or back to draft), and Merge, which opens the merge
 * panel (method, message, delete the branch, auto-merge; a merge queue or train as it comes). Its tabs: Overview
 * (reviews, checks, description, the conversation and a comment), Files (the diff of each file in the Code tab's diff
 * view, threads on lines), Commits, and Pipelines (jobs by stage, logs, retry and cancel).
 */
export function PullRequestDialog() {
  const shown = useShownPull();
  if (!shown) return null;
  return <PullDialog key={shown.url} url={shown.url} projectId={shown.projectId} />;
}

function PullDialog({ url, projectId }: { url: string; projectId: string | null }) {
  const [pull, setPull] = useState<PullView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<
    'approve' | 'requestChanges' | 'merge' | 'draft' | 'autoOff' | 'deleteBranch' | null
  >(null);
  const [asking, setAsking] = useState(false);
  const [merging, setMerging] = useState(false);
  const [comment, setComment] = useState('');
  const [method, setMethod] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [files, setFiles] = useState<PullFiles | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [commits, setCommits] = useState<PullCommit[] | null>(null);
  const [discussion, setDiscussion] = useState<PullDiscussion | null>(null);
  const { openMenu } = useOverlay();
  const ci = usePulls().find((p) => p.url === pull?.url) ?? null;

  useEffect(() => {
    let live = true;
    api.pullView(url).then(
      (view) => live && setPull(view),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    api.pullDiscussion(url).then(
      (d) => live && setDiscussion(d),
      () => live && setDiscussion({ threads: [], comments: [] }),
    );
    return () => {
      live = false;
    };
  }, [url]);

  // The files and the commits are read when their tab first opens.
  const wantFiles = tab === 'files';
  useEffect(() => {
    if (!wantFiles || files || filesError) return;
    api.pullFiles(url).then(setFiles, (e: unknown) => setFilesError(errorMessage(e)));
  }, [wantFiles, files, filesError, url]);
  const wantCommits = tab === 'commits';
  useEffect(() => {
    if (!wantCommits || commits) return;
    api.pullCommits(url).then(setCommits, (e: unknown) => {
      notify.error('Couldn’t read the commits', e);
      setCommits([]);
    });
  }, [wantCommits, commits, url]);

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

  async function merge(options: MergeOptions) {
    if (!pull) return;
    const queue = pull.mergeQueue;
    const { ref } = words(pull);
    const queued = queueWords(pull);
    setBusy('merge');
    try {
      const next = await api.pullMerge(pull.url, chosen, options);
      setPull(next);
      setMerging(false);
      if (options.auto) notify.success('Auto-merge is on', `${ref} merges once its checks pass`);
      else notify.success(queue ? queued.done : 'Merged', `${ref} into ${pull.base}`);
    } catch (e) {
      notify.error(queue ? `Couldn’t ${queued.button.toLowerCase()}` : 'Couldn’t merge', e, {
        retry: () => merge(options),
      });
    } finally {
      setBusy(null);
    }
  }

  /** A move of the header that answers with the pull request read again. */
  async function act(kind: 'draft' | 'autoOff' | 'deleteBranch', call: () => Promise<PullView>, failed: string) {
    setBusy(kind);
    try {
      setPull(await call());
    } catch (e) {
      notify.error(failed, e);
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
  const unresolved = discussion ? openThreads(discussion.threads) : 0;
  const conversation = discussion
    ? discussion.comments.length + discussion.threads.filter((t) => t.path === null).length
    : 0;

  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && closePull()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pull-title"
        className="relative flex h-[88vh] w-full max-w-6xl animate-sheet flex-col rounded-sheet bg-panel shadow-[inset_0_0_0_1px_var(--color-border-strong),0_24px_60px_-20px_var(--ava-glass-depth)]"
      >
        <header className="flex flex-col gap-3 px-5 pt-4 pb-3">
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
                  {pull.autoMerge && pull.state === 'open' && (
                    <span className="inline-flex h-5 items-center gap-1 rounded-chip bg-accent/14 px-1.5 font-medium text-accent-text">
                      <GitMergeIcon className="size-3" /> Auto-merge on
                    </span>
                  )}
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
                    {pull.draft && (
                      <Button
                        disabled={busy !== null}
                        onClick={() =>
                          void act(
                            'draft',
                            () => api.pullSetDraft(pull.url, false),
                            'Couldn’t mark it ready for review',
                          )
                        }
                      >
                        {busy === 'draft' ? 'Marking…' : 'Ready for review'}
                      </Button>
                    )}
                    {pull.autoMerge && (
                      <Button
                        disabled={busy !== null}
                        onClick={() =>
                          void act('autoOff', () => api.pullAutoMergeOff(pull.url), 'Couldn’t turn auto-merge off')
                        }
                      >
                        {busy === 'autoOff' ? 'Turning off…' : 'Cancel auto-merge'}
                      </Button>
                    )}
                    {!pull.draft && (
                      <IconButton
                        label="More"
                        disabled={busy !== null}
                        onClick={(event) =>
                          openMenu(event, [
                            {
                              label: 'Back to draft',
                              onSelect: () =>
                                void act(
                                  'draft',
                                  () => api.pullSetDraft(pull.url, true),
                                  'Couldn’t turn it into a draft',
                                ),
                            },
                          ])
                        }
                      >
                        <DotsThreeIcon />
                      </IconButton>
                    )}
                    <div className="flex">
                      <Button
                        variant="primary"
                        aria-expanded={merging}
                        disabled={mergeWait !== null || busy !== null}
                        onClick={() => setMerging(!merging)}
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
                                onSelect: () => {
                                  setMethod(m);
                                  setMerging(true);
                                },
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
              {pull.state !== 'open' && pull.headExists && (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted">
                    Its <span className="font-mono text-[11.5px] text-foreground">{pull.head}</span> branch is still
                    there.
                  </span>
                  <Button
                    disabled={busy !== null}
                    onClick={() =>
                      void act('deleteBranch', () => api.pullDeleteBranch(pull.url), 'Couldn’t delete the branch')
                    }
                  >
                    <TrashIcon /> {busy === 'deleteBranch' ? 'Deleting…' : 'Delete the branch'}
                  </Button>
                </div>
              )}
              {merging && pull.state === 'open' && mergeWait === null && (
                <MergePanel
                  pull={pull}
                  method={chosen}
                  onMethod={setMethod}
                  checksPending={ci !== null && ci.state !== 'passing'}
                  confirmLabel={queueWords(pull).button}
                  explain={
                    pull.mergeQueue
                      ? `${words(pull).site} merges it into ${pull.base} once ${pull.mergeTrain || pull.provider === 'github' ? 'the queue’s checks pass' : 'its pipeline passes'}.`
                      : `Its ${pull.head} branch goes into ${pull.base}.`
                  }
                  busy={busy === 'merge'}
                  onMerge={(options) => void merge(options)}
                  onCancel={() => setMerging(false)}
                />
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
              <Tabs<Tab>
                label={`The ${words(pull).noun}`}
                value={tab}
                onChange={setTab}
                className="self-start"
                options={[
                  {
                    id: 'overview',
                    label: conversation ? `Overview · ${conversation}` : 'Overview',
                    icon: ChatCenteredTextIcon,
                  },
                  {
                    id: 'files',
                    label: `Files · ${pull.changedFiles}${unresolved ? ` · ${unresolved} open` : ''}`,
                    icon: FilesIcon,
                  },
                  { id: 'commits', label: commits ? `Commits · ${commits.length}` : 'Commits', icon: GitCommitIcon },
                  { id: 'pipelines', label: gitlab ? 'Pipelines' : 'Checks', icon: PulseIcon },
                ]}
              />
            </>
          )}
        </header>
        {pull && tab === 'files' && (
          <div className="flex min-h-0 flex-1 flex-col border-t border-border px-5 pt-3 pb-4">
            {filesError ? (
              <p className="text-danger">{filesError}</p>
            ) : (
              <PullFilesTab
                pull={pull}
                projectId={projectId}
                files={files}
                discussion={discussion}
                onDiscussion={setDiscussion}
              />
            )}
          </div>
        )}
        {pull && tab !== 'files' && (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto border-t border-border px-5 pt-4 pb-5">
            {tab === 'overview' && (
              <Overview
                pull={pull}
                projectId={projectId}
                decision={decision ?? null}
                ci={ci}
                discussion={discussion}
                onDiscussion={setDiscussion}
              />
            )}
            {tab === 'commits' && <Commits commits={commits} />}
            {tab === 'pipelines' && <PullPipelinesTab pull={pull} />}
          </div>
        )}
      </div>
    </div>
  );
}

function Overview({
  pull,
  projectId,
  decision,
  ci,
  discussion,
  onDiscussion,
}: {
  pull: PullView;
  projectId: string | null;
  decision: { label: string; tone: string } | null;
  ci: ReturnType<typeof usePulls>[number] | null;
  discussion: PullDiscussion | null;
  onDiscussion: (next: PullDiscussion) => void;
}) {
  const general = discussion?.threads.filter((t) => t.path === null) ?? [];
  // Comments and discussions on the merge request, oldest first.
  const entries: (
    | { kind: 'comment'; at: string; comment: PullComment }
    | { kind: 'thread'; at: string; thread: ReviewThread }
  )[] = [
    ...(discussion?.comments.map((c) => ({ kind: 'comment' as const, at: c.createdAt ?? '', comment: c })) ?? []),
    ...general.map((t) => ({ kind: 'thread' as const, at: t.comments[0]?.createdAt ?? '', thread: t })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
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
      <section aria-label="Conversation" className="flex flex-col gap-2.5">
        <h3 className="flex items-center gap-1.5 text-xs text-muted">
          <ListChecksIcon className="size-3.5" /> Conversation
        </h3>
        {!discussion && <SkeletonList rows={2} label="Reading the conversation" />}
        {discussion && entries.length === 0 && <p className="text-muted">No comment yet.</p>}
        {entries.map((entry) =>
          entry.kind === 'thread' ? (
            <ThreadCard
              key={entry.thread.id}
              pull={pull}
              projectId={projectId}
              thread={entry.thread}
              onDiscussion={onDiscussion}
            />
          ) : (
            <CommentView key={entry.comment.id} comment={entry.comment} />
          ),
        )}
        <Composer
          label="A comment"
          placeholder={`Comment on this ${words(pull).noun}…`}
          send={async (body) => onDiscussion(await api.pullComment(pull.url, body))}
        />
      </section>
    </div>
  );
}

function Commits({ commits }: { commits: PullCommit[] | null }) {
  if (!commits) return <SkeletonList rows={4} label="Reading the commits" />;
  if (commits.length === 0) return <p className="text-muted">No commit.</p>;
  return (
    <ul aria-label="Commits" className="mx-auto flex w-full max-w-3xl flex-col">
      {commits.map((c) => (
        <li key={c.sha}>
          <button
            type="button"
            disabled={!c.url}
            onClick={() => c.url && void openExternal(c.url)}
            title={c.url ? 'Open the commit on the site' : undefined}
            className="flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-hover"
          >
            <GitCommitIcon className="size-3.5 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{c.title}</span>
            <span className="shrink-0 text-xs text-muted">{c.author}</span>
            {c.at && <span className="shrink-0 text-xs text-faint">{timeAgo(c.at)}</span>}
            <span className="shrink-0 font-mono text-[11px] text-faint">{c.sha.slice(0, 7)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
