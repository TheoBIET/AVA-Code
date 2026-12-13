import { afterEach, describe, expect, test } from 'vitest';

import {
  canSendReview,
  closeReview,
  focusedReview,
  openReview,
  type ReviewFocus,
  reviewComments,
  reviewPicks,
  reviewWorkspace,
  sameFolder,
} from './reviewAsk';
import type { Canvas, Comment, Frame, Section } from './types';

const frame = (id: string, over: Partial<Frame> = {}): Frame => ({
  id,
  name: id,
  url: '/',
  x: 0,
  y: 0,
  width: 1440,
  height: 900,
  z: 1,
  ...over,
});

const section = (id: string, name: string): Section => ({ id, name, x: 0, y: 0, width: 100, height: 100 });

const comment = (id: string, frameId: string, author: string, at: number): Comment => ({
  id,
  frame: frameId,
  author,
  body: `${id} body`,
  at,
  replies: [],
});

const canvas = (over: Partial<Canvas> = {}): Canvas => ({
  version: 1,
  background: 'auto',
  pages: [
    {
      id: 'p1',
      name: 'Checkout',
      sections: [section('s1', 'Checkout · 3 variants'), section('s2', 'Live'), section('s3', 'Receipt')],
      frames: [
        frame('a', { section: 's1', variant: 'A' }),
        frame('a-phone', { section: 's1', variant: 'A', twinOf: 'a', width: 390 }),
        frame('b', { section: 's1', variant: 'B', name: 'B · Steps' }),
        frame('c', { section: 's2' }),
        frame('r', { section: 's3', name: 'Receipt' }),
      ],
      images: [],
    },
  ],
  picks: {},
  comments: [],
  proofs: [],
  ...over,
});

const focus = (askId: string, root: string): ReviewFocus => ({
  askId,
  projectId: 'p',
  root,
  page: 'p1',
  sections: ['s1'],
});

afterEach(() => {
  for (const id of ['ask-1', 'ask-2', 'ask-3']) closeReview(id);
});

describe('reviewComments', () => {
  test('reviewComments keeps your comments made after the ask on frames of its sections', () => {
    const c = canvas({
      comments: [
        comment('you-5', 'a', 'you', 5),
        comment('you-20', 'a-phone', 'you', 20),
        comment('claude-25', 'a', 'Claude', 25),
        comment('you-30', 'c', 'you', 30),
      ],
    });
    expect(reviewComments(c, ['s1'], 10).map((x) => x.id)).toEqual(['you-20']);
  });

  test('a twin without a section of its own counts in its main frame’s, and the oldest comes first', () => {
    const c = canvas({ comments: [comment('late', 'a-phone', 'you', 40), comment('early', 'b', 'you', 15)] });
    const page = c.pages[0];
    if (!page) throw new Error('no page');
    page.frames = page.frames.map((f) => (f.id === 'a-phone' ? { ...f, section: undefined } : f));
    expect(reviewComments(c, ['s1'], 10).map((x) => x.id)).toEqual(['early', 'late']);
  });

  test('a comment on a frame that is gone is left out', () => {
    const c = canvas({ comments: [comment('orphan', 'gone', 'you', 30)] });
    expect(reviewComments(c, ['s1'], 10)).toEqual([]);
  });
});

describe('reviewPicks', () => {
  test('reviewPicks gives each asked section its picked frame or null, in the asked order', () => {
    const c = canvas({ picks: { s1: 'b' } });
    const picks = reviewPicks(c, ['s3', 's1']);
    expect(picks.map((p) => p.section.id)).toEqual(['s3', 's1']);
    expect(picks[0]?.frame).toBeNull();
    expect(picks[1]?.frame?.id).toBe('b');
    expect(picks[1]?.frame?.name).toBe('B · Steps');
  });

  test('a section no longer on the canvas is left out, and a pick of a frame that is gone is none', () => {
    const c = canvas({ picks: { s1: 'removed' } });
    const picks = reviewPicks(c, ['s1', 'gone']);
    expect(picks).toHaveLength(1);
    expect(picks[0]?.section.name).toBe('Checkout · 3 variants');
    expect(picks[0]?.frame).toBeNull();
  });
});

describe('canSendReview', () => {
  test('canSendReview needs a pick or a note', () => {
    expect(canSendReview([{ frame: null }], '')).toBe(false);
    expect(canSendReview([{ frame: null }], '   \n')).toBe(false);
    expect(canSendReview([{ frame: null }], 'None of them: see comments')).toBe(true);
    expect(canSendReview([{ frame: null }, { frame: frame('b') }], '')).toBe(true);
  });

  test('comments alone are enough, as the backend takes them', () => {
    expect(canSendReview([{ frame: null }], '', 1)).toBe(true);
    expect(canSendReview([{ frame: null }], '', 0)).toBe(false);
  });
});

describe('the focus', () => {
  test('openReview keeps one focus per root and closeReview lets it go', () => {
    openReview(focus('ask-1', '/r'));
    openReview(focus('ask-2', '/r'));
    expect(focusedReview('/r')?.askId).toBe('ask-2');
    closeReview('ask-1');
    expect(focusedReview('/r')?.askId).toBe('ask-2');
    closeReview('ask-2');
    expect(focusedReview('/r')).toBeNull();
  });

  test('a root with a trailing slash is the same root', () => {
    openReview(focus('ask-3', '/Users/jules/ava/sessions/halden-store/stripe-elements/'));
    expect(focusedReview('/Users/jules/ava/sessions/halden-store/stripe-elements')?.askId).toBe('ask-3');
    expect(focusedReview('/Users/jules/ava/sessions/halden-store/stripe')).toBeNull();
  });
});

describe('folders', () => {
  test('sameFolder trims trailing slashes and nothing else', () => {
    expect(sameFolder('/a/b/', '/a/b')).toBe(true);
    expect(sameFolder('/a/b//', '/a/b/')).toBe(true);
    expect(sameFolder('/a/b', '/a/bc')).toBe(false);
    expect(sameFolder('/', '/')).toBe(true);
  });

  test('reviewWorkspace: the project folder is no session, a known session is opened, a missing one is gone', () => {
    const sessions = [
      { path: '/s/halden-store/stripe-elements', missing: false },
      { path: '/s/halden-store/old', missing: true },
    ];
    expect(reviewWorkspace('/dev/halden-store/', '/dev/halden-store', sessions)).toEqual({ workspace: null });
    expect(reviewWorkspace('/s/halden-store/stripe-elements/', '/dev/halden-store', sessions)).toEqual({
      workspace: '/s/halden-store/stripe-elements',
    });
    expect(reviewWorkspace('/s/halden-store/old', '/dev/halden-store', sessions)).toBe('gone');
    expect(reviewWorkspace('/s/halden-store/nowhere', '/dev/halden-store', sessions)).toBe('gone');
  });
});
