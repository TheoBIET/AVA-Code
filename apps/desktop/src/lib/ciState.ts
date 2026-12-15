import type { CheckState, CiCheck, PullCi, Task, TaskStatus } from './api';
import { parsePullUrl, pullLabel } from './pulls';

/*
 * The CI loop's pure logic, apart from its store (`ci.ts`) so the tests run it without Tauri: which pull request a task
 * or a session has, the checks in order and in words, and when a task is ready to merge.
 */

/**
 * `https://github.com/owner/repo/pull/12`, or a GitLab merge request's `https://host/group/project/-/merge_requests/12`,
 * whatever the link's tail (`/files`, `#…`), as `ci.rs` keeps it; null for another link.
 */
export function canonicalPull(url: string | null | undefined): string | null {
  return url ? (parsePullUrl(url)?.url ?? null) : null;
}

/** The task's pull request as the CI loop last read it. */
export function pullOfTask(pulls: readonly PullCi[], task: Pick<Task, 'pullRequest'>): PullCi | null {
  const url = canonicalPull(task.pullRequest);
  return url ? (pulls.find((p) => p.url === url) ?? null) : null;
}

/** The open pull request of a session's branch, else its last one. */
export function pullOfBranch(pulls: readonly PullCi[], projectId: string, branch: string | null): PullCi | null {
  if (!branch) return null;
  const mine = pulls.filter((p) => p.projectId === projectId && p.branch === branch);
  return mine.find((p) => p.pullState === 'open') ?? mine[0] ?? null;
}

/** The columns where passing checks mean the work can be merged. */
const MERGE_COLUMNS: TaskStatus[] = ['inReview', 'waitingForMerge'];

/** Its checks pass and it waits on a review or a merge: the card says so. AVA never merges by itself. */
export function mergeReady(task: Pick<Task, 'status'>, pull: PullCi | null): boolean {
  return Boolean(pull && pull.pullState === 'open' && pull.state === 'passing' && MERGE_COLUMNS.includes(task.status));
}

export const CHECK_WORDS: Record<CheckState, string> = {
  none: 'No checks',
  pending: 'Checks running',
  passing: 'Checks passing',
  failing: 'Checks failing',
  skipped: 'Skipped',
};

/** A state's colour (a token), always with a word or an icon beside it. */
export const CHECK_TONES: Record<CheckState, string> = {
  none: 'text-faint',
  pending: 'text-warning',
  passing: 'text-success',
  failing: 'text-danger',
  skipped: 'text-faint',
};

/** A dot's fill, for the same states. */
export const CHECK_DOTS: Record<CheckState, string> = {
  none: 'bg-faint',
  pending: 'bg-warning',
  passing: 'bg-success',
  failing: 'bg-danger',
  skipped: 'bg-faint',
};

const ORDER: CheckState[] = ['failing', 'pending', 'passing', 'skipped', 'none'];

/** Failing first, then running, passing and skipped; by name within each. */
export function sortChecks(checks: readonly CiCheck[]): CiCheck[] {
  return [...checks].sort(
    (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || checkName(a).localeCompare(checkName(b)),
  );
}

/** `CI / test`: the workflow and the job, or a status's name. */
export function checkName(check: Pick<CiCheck, 'name' | 'workflow'>): string {
  return check.workflow ? `${check.workflow} / ${check.name}` : check.name;
}

/** "2 failing, 1 running, 5 passing": the checks counted, the empty states left out. */
export function checksSummary(checks: readonly CiCheck[]): string {
  const count = (state: CheckState) => checks.filter((c) => c.state === state).length;
  const parts: [CheckState, string][] = [
    ['failing', 'failing'],
    ['pending', 'running'],
    ['passing', 'passing'],
    ['skipped', 'skipped'],
  ];
  const said = parts.filter(([state]) => count(state) > 0).map(([state, word]) => `${count(state)} ${word}`);
  return said.length ? said.join(', ') : 'No checks yet';
}

/** The pull request's state in a line: its tooltip on a card or a session. */
export function pullTitle(pull: PullCi): string {
  const label = pullLabel(pull);
  if (pull.pullState === 'merged') return `${label} merged`;
  if (pull.pullState === 'closed') return `${label} closed`;
  return `${label}: ${CHECK_WORDS[pull.state].toLowerCase()} (${checksSummary(pull.checks)})`;
}
