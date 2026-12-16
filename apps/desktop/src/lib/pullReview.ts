// A pull request's review in AVA's dialog, the parts that are only data: where a comment may go, the threads of a
// file, a thread as a message for the agent that owns the branch, a pipeline's stages and the default merge message.

import type { DiffHunk, Pipeline, PipelineJob, PullComment, PullView, ReviewThread } from './api';

/** Whether a line of the new text is inside one of the diff's hunks (GitHub takes comments only there). */
export function inHunks(hunks: DiffHunk[], line: number, side: 'new' | 'old' = 'new'): boolean {
  return hunks.some((h) => {
    const start = side === 'new' ? h.newStart : h.oldStart;
    const count = side === 'new' ? h.newLines : h.oldLines;
    return line >= start && line < start + Math.max(count, 1);
  });
}

/** Whether a comment may go on a line of the new text: anywhere on GitLab, near a change on GitHub. */
export function mayComment(provider: PullView['provider'], hunks: DiffHunk[], line: number): boolean {
  return provider === 'gitlab' || inHunks(hunks, line);
}

/** The threads on lines of a file, its old path counted for a rename. */
export function threadsOf(threads: ReviewThread[], path: string, previousPath: string | null = null): ReviewThread[] {
  return threads.filter((t) => t.path !== null && (t.path === path || t.path === previousPath));
}

/** Threads still to settle: resolvable and not resolved. */
export function openThreads(threads: ReviewThread[]): number {
  return threads.filter((t) => t.resolvable && !t.resolved).length;
}

function quote(comment: PullComment): string {
  const body = comment.body.trim().split('\n');
  return [`> **${comment.author}**: ${body[0] ?? ''}`, ...body.slice(1).map((l) => `> ${l}`)].join('\n');
}

/** A thread as a message to the agent that works on the branch: where it is, what was said, what to do. */
export function threadMessage(pull: PullView, thread: ReviewThread): string {
  const ref = `${pull.provider === 'gitlab' ? '!' : '#'}${pull.number}`;
  let where = `the ${pull.provider === 'gitlab' ? 'merge' : 'pull'} request`;
  if (thread.path && thread.line) where = `${thread.path}:${thread.line}`;
  else if (thread.path && thread.oldLine) where = `${thread.path} (removed line ${thread.oldLine})`;
  else if (thread.path) where = thread.path;
  return [
    `A review thread on ${pull.owner}/${pull.repo}${ref} (${pull.url}), on ${where}:`,
    '',
    ...thread.comments.map(quote),
    '',
    `Address it on this branch (${pull.head}): change the code, commit and push, then say what you changed.`,
  ].join('\n');
}

/** A pipeline's jobs by stage, stages in the order their first job comes; one unnamed stage for GitHub's jobs. */
export function stagesOf(pipeline: Pipeline): { name: string | null; jobs: PipelineJob[] }[] {
  const stages: { name: string | null; jobs: PipelineJob[] }[] = [];
  for (const job of pipeline.jobs) {
    const stage = stages.find((s) => s.name === job.stage);
    if (stage) stage.jobs.push(job);
    else stages.push({ name: job.stage, jobs: [job] });
  }
  return stages;
}

/** What the merge commit says by default, as GitHub or GitLab would write it; editable before merging. */
export function defaultMergeMessage(pull: PullView, method: string): { subject: string; body: string } {
  if (method === 'rebase') return { subject: '', body: '' };
  if (pull.provider === 'gitlab') {
    if (method === 'squash') return { subject: pull.title, body: '' };
    return {
      subject: `Merge branch '${pull.head}' into '${pull.base}'`,
      body: `${pull.title}\n\nSee merge request ${pull.owner}/${pull.repo}!${pull.number}`,
    };
  }
  if (method === 'squash') return { subject: `${pull.title} (#${pull.number})`, body: '' };
  return { subject: `Merge pull request #${pull.number} from ${pull.owner}/${pull.head}`, body: pull.title };
}

/** A file's path split for the list: the folder faint, the name plain. */
export function splitPath(path: string): { folder: string; name: string } {
  const at = path.lastIndexOf('/');
  return at < 0 ? { folder: '', name: path } : { folder: path.slice(0, at + 1), name: path.slice(at + 1) };
}
