import { describe, expect, it } from 'vitest';

import { frameIdFromName, frameName, parseCanvasMessage, parseFrameMessage } from './protocol';

const base = { protocol: 'ava-frame/1', frameId: 'f1' };
const facts = {
  path: 'main > button',
  tag: 'button',
  component: null,
  owners: [],
  source: null,
  text: 'Pay',
  rect: { x: 0, y: 0, width: 10, height: 10 },
  docRect: { x: 0, y: 5, width: 10, height: 10 },
  classes: [],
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

describe('parseFrameMessage', () => {
  it('accepts its own protocol and nothing else', () => {
    expect(parseFrameMessage({ ...base, type: 'scroll', x: 0, y: 120 })).toEqual({
      ...base,
      type: 'scroll',
      x: 0,
      y: 120,
    });
    expect(parseFrameMessage({ protocol: 'ava-frame/2', frameId: 'f1', type: 'scroll', x: 0, y: 0 })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'scroll', x: '0', y: 0 })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'scroll', x: Number.NaN, y: 0 })).toBeNull();
    expect(parseFrameMessage({ protocol: 'ava-frame/1', type: 'ready', url: '/', title: '', react: true })).toBeNull();
    expect(parseFrameMessage({ ...base, frameId: '', type: 'key', key: 'Escape' })).toBeNull();
    expect(parseFrameMessage('webpackHotUpdate')).toBeNull();
    expect(parseFrameMessage(null)).toBeNull();
    expect(parseFrameMessage([])).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'unknown' })).toBeNull();
  });

  it('validates each frame message type', () => {
    expect(parseFrameMessage({ ...base, type: 'ready', url: '/', title: 't', react: true })).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'ready', url: '/', title: 't', react: 'yes' })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'hovered', facts })).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'hovered', facts: null })).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'hovered', facts: { ...facts, rect: { x: 0 } } })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'hovered', facts: { ...facts, owners: [1] } })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'hovered', facts: { ...facts, layout: {} } })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'selected', facts, additive: true })).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'selected', facts })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'anchors', rects: { a: null, b: facts.rect } })).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'anchors', rects: { a: 3 } })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'navigated', url: '/x' })).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'error', message: 'boom' })).not.toBeNull();
    expect(
      parseFrameMessage({ ...base, type: 'captured', requestId: 'r', png: 'AAAA', width: 1, height: 2 }),
    ).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'captureFailed', requestId: 'r', reason: 'no' })).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'key', key: 'Escape' })).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'key', key: 'Enter' })).toBeNull();
  });
});

describe('parseCanvasMessage', () => {
  it('accepts the canvas messages', () => {
    expect(parseCanvasMessage({ ...base, type: 'hover', x: 1, y: 2 })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'clearHover' })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'select', x: 1, y: 2, additive: false })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'select', x: 1, y: 2 })).toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'selectPath', path: 'a > b' })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'clearSelection' })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'zoom', zoom: 0.5 })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'zoom', zoom: 0 })).toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'mode', mode: 'comment' })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'mode', mode: 'draw' })).toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'track', anchors: [{ id: 'a', path: 'p' }] })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'track', anchors: [{ id: 'a' }] })).toBeNull();
  });

  it('validates capture requests', () => {
    const ok = { ...base, type: 'capture', requestId: 'r', ratio: 2 };
    expect(parseCanvasMessage({ ...ok, target: { kind: 'frame' } })).not.toBeNull();
    expect(parseCanvasMessage({ ...ok, target: { kind: 'element', path: 'a' } })).not.toBeNull();
    expect(parseCanvasMessage({ ...ok, target: { kind: 'element' } })).toBeNull();
    expect(parseCanvasMessage({ ...ok, target: { kind: 'frame' }, ratio: -1 })).toBeNull();
  });

  it('rejects malformed input and frame messages', () => {
    expect(parseCanvasMessage('x')).toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'scroll', x: 0, y: 0 })).toBeNull();
    expect(parseCanvasMessage({ protocol: 'ava-frame/2', frameId: 'f1', type: 'clearHover' })).toBeNull();
  });
});

describe('frame names', () => {
  it('carry the frame id', () => {
    expect(frameIdFromName(frameName('f1'))).toBe('f1');
    expect(frameIdFromName('stripe-iframe')).toBeNull();
    expect(frameIdFromName('ava-frame:')).toBeNull();
  });
});
