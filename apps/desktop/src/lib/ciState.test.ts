import { describe, expect, it } from 'vitest';

import type { CiCheck, PullCi } from './api';
import {
  canonicalPull,
  checkName,
  checksSummary,
  mergeReady,
  pullInfra,
  pullOfBranch,
  pullOfTask,
  pullTitle,
  sortChecks,
} from './ciState';
import { headline } from './inboxItems';

function check(name: string, state: CiCheck['state'], workflow: string | null = 'CI'): CiCheck {
  return { name, workflow, state, conclusion: null, url: null, startedAt: null, completedAt: null };
}

function pull(fields: Partial<PullCi> = {}): PullCi {
  return {
    url: 'https://github.com/halden/payments-api/pull/91',
    projectId: 'store',
    taskId: 't3',
    number: 91,
    title: 'Partial refunds',
    branch: 'partial-refunds',
    headSha: '9c41e07',
    pullState: 'open',
    state: 'failing',
    checks: [check('lint', 'passing'), check('test', 'failing'), check('Vercel', 'pending', null)],
    changedAt: 0,
    failedAt: 0,
    fixes: [],
    ...fields,
  };
}

describe('the CI loop in the UI', () => {
  it('finds the pull request of a task and of a session', () => {
    const red = pull();
    const merged = pull({ url: 'https://github.com/halden/store-web/pull/7', branch: 'old', pullState: 'merged' });
    const pulls = [merged, red];
    expect(pullOfTask(pulls, { pullRequest: 'https://github.com/halden/payments-api/pull/91/files' })).toBe(red);
    expect(pullOfTask(pulls, { pullRequest: 'https://gitlab.com/halden/x/-/merge_requests/2' })).toBeNull();
    expect(pullOfTask(pulls, { pullRequest: null })).toBeNull();
    expect(pullOfBranch(pulls, 'store', 'partial-refunds')).toBe(red);
    expect(pullOfBranch(pulls, 'other', 'partial-refunds')).toBeNull();
    expect(pullOfBranch(pulls, 'store', null)).toBeNull();
    // A multi-repo session's repositories share the branch: each has its own pull request.
    expect(pullOfBranch(pulls, 'store', 'partial-refunds', 'halden/payments-api')).toBe(red);
    expect(pullOfBranch(pulls, 'store', 'partial-refunds', 'halden/store-web')).toBeNull();
    expect(
      pullOfBranch(
        [pull({ url: 'https://gitlab.com/halden/platform/api/-/merge_requests/4', branch: 'partial-refunds' })],
        'store',
        'partial-refunds',
        'halden/platform/api',
      ),
    ).not.toBeNull();
    expect(canonicalPull('https://github.com/a/b/pull/3#discussion_r1')).toBe('https://github.com/a/b/pull/3');
    expect(canonicalPull('https://gitlab.com/halden/x/-/merge_requests/2/pipelines')).toBe(
      'https://gitlab.com/halden/x/-/merge_requests/2',
    );
    expect(canonicalPull('https://github.com/a/b/-/merge_requests/2')).toBeNull();
  });

  it('tells a CI that could not run from code that fails', () => {
    const read = (infra: 'billing' | 'runner' | null) => ({ infra, message: null });
    const billing = { ...check('test', 'failing'), diagnosis: read('billing') };
    const runner = { ...check('lint', 'failing'), diagnosis: read('runner') };
    expect(pullInfra(pull({ checks: [runner, billing, check('build', 'passing')] }))).toBe('billing');
    expect(pullInfra(pull({ checks: [runner, check('e2e', 'failing')] }))).toBeNull();
    expect(pullInfra(pull({ checks: [runner, { ...check('e2e', 'failing'), diagnosis: read(null) }] }))).toBeNull();
    expect(pullInfra(pull({ state: 'passing', checks: [runner] }))).toBeNull();
  });

  it('says ready to merge only for green checks waiting on a review or a merge', () => {
    const green = pull({ state: 'passing' });
    expect(mergeReady({ status: 'inReview' }, green)).toBe(true);
    expect(mergeReady({ status: 'waitingForMerge' }, green)).toBe(true);
    expect(mergeReady({ status: 'inProgress' }, green)).toBe(false);
    expect(mergeReady({ status: 'inReview' }, pull())).toBe(false);
    expect(mergeReady({ status: 'inReview' }, pull({ state: 'passing', pullState: 'merged' }))).toBe(false);
    expect(mergeReady({ status: 'inReview' }, null)).toBe(false);
  });

  it('puts the checks in order and in words', () => {
    const red = pull();
    expect(sortChecks(red.checks).map((c) => c.name)).toEqual(['test', 'Vercel', 'lint']);
    expect(checkName(red.checks[1] ?? check('', 'none'))).toBe('CI / test');
    expect(checkName(check('Vercel', 'pending', null))).toBe('Vercel');
    expect(checksSummary(red.checks)).toBe('1 failing, 1 running, 1 passing');
    expect(checksSummary([])).toBe('No checks yet');
    expect(pullTitle(red)).toBe('#91: checks failing (1 failing, 1 running, 1 passing)');
    expect(pullTitle(pull({ pullState: 'merged' }))).toBe('#91 merged');
  });

  it('names a CI failure in a notification', () => {
    const item = {
      id: 'ci:x:1',
      kind: 'ciFailed' as const,
      projectId: 'store',
      at: 0,
      taskId: 't3',
      taskKey: 'STO-3',
      taskTitle: 'Partial refunds',
      who: null,
      summary: 'CI failed on #91: test',
      folder: null,
      url: null,
      messageId: null,
      snoozedUntil: null,
    };
    expect(headline(item)).toBe('CI failed on STO-3');
    expect(headline({ ...item, taskKey: null })).toBe('CI failed on a pull request');
  });
});
