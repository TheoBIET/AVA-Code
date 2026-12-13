import { describe, expect, test } from 'vitest';

import { anchorOf, commentPins, newComment, trackedAnchors } from './comments';
import type { ElementFacts } from './protocol';
import type { Comment, Frame, Page } from './types';

const frame = (id: string, over: Partial<Frame> = {}): Frame => ({
  id,
  name: id,
  url: '/checkout',
  x: 1000,
  y: 500,
  width: 390,
  height: 844,
  z: 1,
  ...over,
});

const page: Page = {
  id: 'p1',
  name: 'Checkout',
  sections: [{ id: 's-hidden', name: 'Old', x: 0, y: 3000, width: 900, height: 900, hidden: true }],
  frames: [frame('b'), frame('gone-frame', { section: 's-hidden', y: 3100 }), frame('hidden', { hidden: true })],
  images: [],
};

const comment = (id: string, over: Partial<Comment> = {}): Comment => ({
  id,
  frame: 'b',
  anchor: { path: 'button.pay', owners: [], rect: { x: 20, y: 600, width: 350, height: 48 } },
  author: 'you',
  body: 'Bigger',
  at: 1,
  replies: [],
  ...over,
});

const facts: ElementFacts = {
  path: 'main > button.pay',
  tag: 'button',
  component: 'PayButton',
  owners: ['CheckoutForm'],
  source: null,
  text: 'Pay 214,00 €',
  rect: { x: 20, y: 100, width: 350, height: 48 },
  docRect: { x: 20, y: 1400, width: 350, height: 48 },
  classes: ['pay'],
  layout: {
    display: 'block',
    position: 'static',
    flexDirection: 'row',
    gap: 'normal',
    padding: '0px',
    margin: '0px',
    gridTemplateColumns: 'none',
    justifyContent: 'normal',
    alignItems: 'normal',
  },
  attributes: {},
};

describe('anchors', () => {
  test('anchorOf keeps the element’s facts and its document box', () => {
    expect(anchorOf(facts)).toEqual({
      path: 'main > button.pay',
      component: 'PayButton',
      owners: ['CheckoutForm'],
      text: 'Pay 214,00 €',
      rect: { x: 20, y: 1400, width: 350, height: 48 },
    });
  });

  test('an element without a component or text leaves them out', () => {
    const anchor = anchorOf({ ...facts, component: null, text: null });
    expect(anchor).not.toHaveProperty('component');
    expect(anchor).not.toHaveProperty('text');
  });

  test('a long text is cut', () => {
    expect(anchorOf({ ...facts, text: 'x'.repeat(900) }).text).toHaveLength(280);
  });

  test('newComment is the user’s, anchored, with its capture', () => {
    expect(newComment('c1', 'b', facts, '.ava/design/captures/pay.png', '  Bigger please \n', 42)).toEqual({
      id: 'c1',
      frame: 'b',
      anchor: anchorOf(facts),
      capture: '.ava/design/captures/pay.png',
      author: 'you',
      body: 'Bigger please',
      at: 42,
      replies: [],
    });
    expect(newComment('c2', 'b', facts, null, 'x', 1)).not.toHaveProperty('capture');
  });

  test('trackedAnchors lists a frame’s anchored comments, resolved ones too', () => {
    const comments = [
      comment('c1'),
      comment('c2', { resolved: true, anchor: { path: 'h1', owners: [], rect: { x: 0, y: 0, width: 1, height: 1 } } }),
      comment('c3', { frame: 'other' }),
      comment('c4', { anchor: undefined }),
    ];
    expect(trackedAnchors(comments, 'b')).toEqual([
      { id: 'c1', path: 'button.pay' },
      { id: 'c2', path: 'h1' },
    ]);
  });
});

describe('commentPins', () => {
  test('pins number every comment in order and sit at the live rect when tracked', () => {
    const comments = [comment('c1'), comment('c2', { frame: 'other' }), comment('c3', { resolved: true })];
    const pins = commentPins(
      page,
      comments,
      { b: { c1: { x: 20, y: 100, width: 350, height: 48 }, c3: { x: 0, y: 0, width: 100, height: 20 } } },
      {},
    );
    expect(pins).toEqual([
      { id: 'c1', number: 1, frame: 'b', point: { x: 1370, y: 600 }, resolved: false, gone: false },
      { id: 'c3', number: 3, frame: 'b', point: { x: 1100, y: 500 }, resolved: true, gone: false },
    ]);
  });

  test('untracked, a pin uses the stored rect minus the frame’s scroll', () => {
    expect(commentPins(page, [comment('c1')], {}, { b: { x: 0, y: 200 } })[0]?.point).toEqual({ x: 1370, y: 900 });
    // Scrolled out of the frame's viewport: no pin.
    expect(commentPins(page, [comment('c1')], {}, { b: { x: 0, y: 900 } })).toEqual([]);
  });

  test('a null rect means the element is gone: the pin stays at its stored place, marked gone', () => {
    const pins = commentPins(page, [comment('c1')], { b: { c1: null } }, {});
    expect(pins).toEqual([
      { id: 'c1', number: 1, frame: 'b', point: { x: 1370, y: 1100 }, resolved: false, gone: true },
    ]);
  });

  test('a gone element whose stored place is out of view keeps its pin at the frame’s top right', () => {
    const far = comment('c1', { anchor: { path: 'x', owners: [], rect: { x: 0, y: 5000, width: 10, height: 10 } } });
    expect(commentPins(page, [far], { b: { c1: null } }, {})[0]?.point).toEqual({ x: 1390, y: 500 });
  });

  test('a comment without an anchor pins the frame’s top right corner', () => {
    expect(commentPins(page, [comment('c1', { anchor: undefined })], {}, {})[0]?.point).toEqual({ x: 1390, y: 500 });
  });

  test('hidden frames and frames of hidden sections show no pins', () => {
    const comments = [comment('c1', { frame: 'hidden' }), comment('c2', { frame: 'gone-frame' })];
    expect(commentPins(page, comments, {}, {})).toEqual([]);
  });
});
