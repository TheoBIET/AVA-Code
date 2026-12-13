import { afterEach, describe, expect, test } from 'vitest';

import type { Ask, AskReply } from '../api';
import {
  canSendReview,
  closeReview,
  fitBelow,
  focusedReview,
  openReview,
  reviewBarPlace,
  type ReviewFocus,
  reviewComments,
  reviewMoves,
  reviewPicks,
  reviewRefusal,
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

  test('your reply since the ask brings its thread in, at the reply’s time; an older reply or another’s does not', () => {
    const reply = (author: string, at: number) => ({ id: `r-${author}-${at}`, author, body: 'Yes', at });
    const c = canvas({
      comments: [
        { ...comment('agent-1', 'b', 'Claude', 2), replies: [reply('Claude', 3), reply('you', 35)] },
        { ...comment('agent-2', 'a', 'Claude', 4), replies: [reply('you', 5)] },
        { ...comment('agent-3', 'a', 'Claude', 6), replies: [reply('Claude', 40)] },
        comment('you-20', 'a', 'you', 20),
      ],
    });
    expect(reviewComments(c, ['s1'], 10).map((x) => x.id)).toEqual(['you-20', 'agent-1']);
  });
});

describe('reviewPicks', () => {
  test('reviewPicks gives each asked section its picked frame or null, in the asked order', () => {
    const c = canvas({ picks: { s1: 'b' } });
    const picks = reviewPicks(c, 'p1', ['s3', 's1']);
    expect(picks.map((p) => p.section.id)).toEqual(['s3', 's1']);
    expect(picks[0]?.frame).toBeNull();
    expect(picks[1]?.frame?.id).toBe('b');
    expect(picks[1]?.frame?.name).toBe('B · Steps');
  });

  test('a section no longer on the canvas is left out, and a pick of a frame that is gone is none', () => {
    const c = canvas({ picks: { s1: 'removed' } });
    const picks = reviewPicks(c, 'p1', ['s1', 'gone']);
    expect(picks).toHaveLength(1);
    expect(picks[0]?.section.name).toBe('Checkout · 3 variants');
    expect(picks[0]?.frame).toBeNull();
  });

  test('only the ask’s page counts, as Rust reads it: a section of that id on another page is gone', () => {
    const c = canvas({ picks: { s1: 'b' } });
    const other = { id: 'p2', name: 'Other', sections: [section('s9', 'Elsewhere')], frames: [], images: [] };
    c.pages.push(other);
    expect(reviewPicks(c, 'p2', ['s1', 's9']).map((p) => p.section.id)).toEqual(['s9']);
    expect(reviewPicks(c, 'p1', ['s9'])).toEqual([]);
    expect(reviewPicks(c, 'gone', ['s1'])).toEqual([]);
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

  const one = { path: '/dev/halden-store', services: [] };
  const sessions = [
    { path: '/s/halden-store/stripe-elements', missing: false },
    { path: '/s/halden-store/old', missing: true },
  ];

  test('reviewWorkspace: the project folder is no session, a known session is opened, a missing one is gone', () => {
    expect(reviewWorkspace('/dev/halden-store/', one, sessions)).toEqual({ workspace: null, repoFocus: null });
    expect(reviewWorkspace('/s/halden-store/stripe-elements/', one, sessions)).toEqual({
      workspace: '/s/halden-store/stripe-elements',
    });
    expect(reviewWorkspace('/s/halden-store/old', one, sessions)).toBe('gone');
    expect(reviewWorkspace('/s/halden-store/nowhere', one, sessions)).toBe('gone');
  });

  test('a project of several repositories: its folder is a plain parent, an ask outside a session is in a clone', () => {
    const several = {
      path: '/dev/tidewater',
      services: [
        { id: 'web', parentId: null, folder: '/dev/tidewater/web' },
        { id: 'api', parentId: null, folder: '/dev/tidewater/api/' },
        // A package of web's monorepo: not a repository of its own.
        { id: 'web-ui', parentId: 'web', folder: '/dev/tidewater/web/packages/ui' },
        { id: 'docs', parentId: null, folder: null },
      ],
    };
    expect(reviewWorkspace('/dev/tidewater/web/', several, [])).toEqual({ workspace: null, repoFocus: 'web' });
    expect(reviewWorkspace('/dev/tidewater/api', several, [])).toEqual({ workspace: null, repoFocus: 'api' });
    expect(reviewWorkspace('/dev/tidewater/web/packages/ui', several, [])).toBe('gone');
  });

  test('an ask in the project’s own folder takes the focus off the clone focused since', () => {
    // The project's folder is a repository of its own, and has a service cloned beside it.
    const mixed = {
      path: '/dev/halden-store',
      services: [{ id: 'docs', parentId: null, folder: '/dev/halden-store/docs' }],
    };
    const place = reviewWorkspace('/dev/halden-store', mixed, []);
    expect(place).toEqual({ workspace: null, repoFocus: null });
    if (place === 'gone') throw new Error('a place');
    // docs is focused: the focus goes back to the project's folder, so the Design view shows the ask's root.
    expect(reviewMoves({ workspace: null, repoFocus: 'docs' }, place)).toEqual({ repoFocus: null });
    // Nothing focused: nothing to move.
    expect(reviewMoves({ workspace: null, repoFocus: null }, place)).toEqual({});
  });

  test('reviewMoves changes only what differs: the session, and the repository the focus moved off since the ask', () => {
    // The ask was made in web; the user has since focused api, in a session.
    const moved = { workspace: '/s/tidewater/offline', repoFocus: 'api' };
    expect(reviewMoves(moved, { workspace: null, repoFocus: 'web' })).toEqual({ workspace: null, repoFocus: 'web' });
    expect(reviewMoves({ workspace: null, repoFocus: 'web' }, { workspace: null, repoFocus: 'web' })).toEqual({});
    expect(reviewMoves({ workspace: null }, { workspace: '/s/halden-store/stripe-elements' })).toEqual({
      workspace: '/s/halden-store/stripe-elements',
    });
    expect(reviewMoves({}, { workspace: null })).toEqual({});
  });
});

describe('the bar’s place', () => {
  test('top centre beside the server bar when there is room, else under it and compact', () => {
    // 1600 wide: a 720 bar starts at 440, past the server bar's 420 and the 8 between.
    expect(reviewBarPlace(1600, { right: 420, bottom: 46 })).toEqual({ top: 8, compact: false });
    // 1000 wide: a 720 bar starts at 140, inside the server bar's 420.
    expect(reviewBarPlace(1000, { right: 420, bottom: 46 })).toEqual({ top: 54, compact: true });
    // Before the server bar is measured.
    expect(reviewBarPlace(1000, { right: 0, bottom: 0 })).toEqual({ top: 8, compact: false });
  });

  test('fitBelow frames the bounds in the room between the bar and the toolbar', () => {
    const viewport = { width: 1000, height: 800 };
    const bounds = { x: 0, y: 0, width: 900, height: 500 };
    const camera = fitBelow(bounds, viewport, 200, 60, 20);
    // Room: 960 wide, 800 - 200 - 60 - 40 = 500 high: the height limits it to 1.
    expect(camera.zoom).toBeCloseTo(1);
    // Its top edge sits at the room's top (200 + 20) and it is centred across.
    expect(camera.y).toBeCloseTo(220);
    expect(camera.x).toBeCloseTo(50);
    const wide = fitBelow({ x: 0, y: 0, width: 6000, height: 1000 }, viewport, 200, 60, 20);
    expect(wide.zoom).toBeCloseTo(960 / 6000);
    // Centred vertically in the room below the bar, not in the whole canvas.
    expect(wide.y + 500 * wide.zoom).toBeCloseTo(200 + (800 - 200 - 60) / 2);
  });
});

describe('reviewRefusal (the browser backend’s check, as Rust settles a review)', () => {
  const ask = (over: Partial<Ask> = {}): Ask => ({
    id: 'ask-r',
    projectId: 'p',
    folder: '/r',
    at: 10,
    title: 'Checkout: pick a variant',
    body: { kind: 'review', page: 'p1', sections: ['s1', 's3'], sectionNames: ['Checkout · 3 variants', 'Receipt'] },
    status: 'open',
    ...over,
  });
  const reply = (over: Partial<Extract<AskReply, { kind: 'review' }>> = {}): AskReply => ({
    kind: 'review',
    comments: [],
    ...over,
  });

  test('a section gone is named as the ask named it', () => {
    const c = canvas({ picks: { s1: 'b' } });
    const page = c.pages[0];
    if (!page) throw new Error('no page');
    page.sections = page.sections.filter((x) => x.id !== 's3');
    expect(reviewRefusal(ask(), reply(), c)).toBe(
      'The section "Receipt" isn\'t on the canvas anymore: skip this review, or ask the agent for a new one.',
    );
  });

  test('no canvas (a session gone) names the first section', () => {
    expect(reviewRefusal(ask(), reply({ note: 'x' }), null)).toBe(
      'The section "Checkout · 3 variants" isn\'t on the canvas anymore: skip this review, or ask the agent for a new one.',
    );
  });

  test('a comment deleted, an empty reply, a reply of the wrong kind are refused; a pick is enough', () => {
    const c = canvas({ comments: [comment('kept', 'a', 'you', 20)] });
    expect(reviewRefusal(ask(), reply({ comments: ['kept', 'gone'] }), c)).toBe(
      'A comment of this review was deleted: reopen the review.',
    );
    expect(reviewRefusal(ask(), reply(), c)).toBe(
      'A review reply is empty: pick a frame, add a comment or write a note.',
    );
    expect(reviewRefusal(ask(), { kind: 'questionnaire', answers: [] }, c)).toBe(
      "This reply doesn't fit this ask: a questionnaire takes answers, a review takes comments.",
    );
    expect(reviewRefusal(ask(), reply({ comments: ['kept'] }), c)).toBeNull();
    expect(reviewRefusal(ask(), reply(), canvas({ picks: { s3: 'r' } }))).toBeNull();
  });
});
