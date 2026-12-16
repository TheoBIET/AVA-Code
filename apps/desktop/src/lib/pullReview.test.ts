import { describe, expect, it } from 'vitest';

import type { Pipeline, PullView, ReviewThread } from './api';
import {
  defaultMergeMessage,
  inHunks,
  mayComment,
  openThreads,
  stagesOf,
  threadMessage,
  threadsOf,
} from './pullReview';
import { samplePullView } from './sampleData';

function demoPull(): PullView {
  const found = samplePullView('https://github.com/halden/store-web/pull/231');
  if (!found) throw new Error('The demo has no store-web#231.');
  return found;
}

const pull = demoPull();

const thread: ReviewThread = {
  id: 'T1',
  path: 'src/checkout/PaymentForm.tsx',
  line: 42,
  oldLine: null,
  resolved: false,
  resolvable: true,
  outdated: false,
  comments: [
    {
      id: 'C1',
      author: 'tomasz-k',
      avatar: null,
      body: 'Declined cards?\nThey need a message.',
      createdAt: null,
      mine: false,
      review: null,
    },
  ],
};

describe('pull review', () => {
  it('takes comments near a change on GitHub, anywhere on GitLab', () => {
    const hunks = [{ oldStart: 10, oldLines: 4, newStart: 10, newLines: 6 }];
    expect(inHunks(hunks, 15)).toBe(true);
    expect(inHunks(hunks, 16)).toBe(false);
    expect(inHunks(hunks, 13, 'old')).toBe(true);
    expect(mayComment('github', hunks, 3)).toBe(false);
    expect(mayComment('gitlab', hunks, 3)).toBe(true);
  });

  it('finds a file’s threads and the open ones', () => {
    const general = { ...thread, id: 'T2', path: null, resolved: true };
    expect(threadsOf([thread, general], 'src/checkout/PaymentForm.tsx')).toHaveLength(1);
    expect(threadsOf([thread], 'src/new.tsx', 'src/checkout/PaymentForm.tsx')).toHaveLength(1);
    expect(openThreads([thread, general])).toBe(1);
  });

  it('writes a thread for the agent', () => {
    const text = threadMessage(pull, thread);
    expect(text).toContain('halden/store-web#231');
    expect(text).toContain('src/checkout/PaymentForm.tsx:42');
    expect(text).toContain('> **tomasz-k**: Declined cards?\n> They need a message.');
    expect(text).toContain('stripe-elements');
  });

  it('groups jobs by stage', () => {
    const job = (id: string, stage: string | null) => ({
      id,
      name: id,
      stage,
      state: 'passing' as const,
      status: 'success',
      url: null,
      startedAt: null,
      completedAt: null,
      canRetry: true,
      canCancel: false,
      canPlay: false,
    });
    const pipeline: Pipeline = {
      id: '1',
      name: 'Pipeline #1',
      state: 'passing',
      status: 'success',
      url: null,
      createdAt: null,
      event: null,
      canRetry: true,
      canCancel: false,
      jobs: [job('build', 'build'), job('unit', 'test'), job('lint', 'test')],
    };
    expect(stagesOf(pipeline).map((s) => [s.name, s.jobs.length])).toEqual([
      ['build', 1],
      ['test', 2],
    ]);
  });

  it('writes the default merge message', () => {
    expect(defaultMergeMessage(pull, 'squash').subject).toBe('Stripe Elements in the checkout form (#231)');
    expect(defaultMergeMessage(pull, 'merge').subject).toBe('Merge pull request #231 from halden/stripe-elements');
    expect(defaultMergeMessage({ ...pull, provider: 'gitlab' }, 'merge').subject).toBe(
      "Merge branch 'stripe-elements' into 'main'",
    );
    expect(defaultMergeMessage(pull, 'rebase').subject).toBe('');
  });
});
