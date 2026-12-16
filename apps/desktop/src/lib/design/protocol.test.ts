import { describe, expect, it } from 'vitest';

import { frameIdFromName, frameName, installedFromName, parseCanvasMessage, parseFrameMessage } from './protocol';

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
    expect(parseFrameMessage({ ...base, type: 'selected', facts, additive: true, trail: ['main'] })).not.toBeNull();
    expect(parseFrameMessage({ ...base, type: 'selected', facts, trail: [] })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'selected', facts, additive: true })).toBeNull();
    const row = { path: 'main', tag: 'main', component: null, text: null, depth: 0, parent: true, open: false };
    expect(parseFrameMessage({ ...base, type: 'tree', rows: [{ ...row, extra: 1 }], cut: false })).toEqual({
      ...base,
      type: 'tree',
      rows: [row],
      cut: false,
    });
    expect(parseFrameMessage({ ...base, type: 'tree', rows: [{ ...row, depth: -1 }], cut: false })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'tree', rows: [row] })).toBeNull();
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
    expect(parseFrameMessage({ ...base, type: 'down', message: '<b>x</b>' })).toEqual({ ...base, type: 'down' });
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
    expect(parseCanvasMessage({ ...base, type: 'hoverPath', path: 'a > b' })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'tree', open: ['main'] })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'tree', open: null })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'tree' })).toBeNull();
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
    expect(frameIdFromName(frameName('f1', true))).toBe('f1');
    expect(installedFromName(frameName('f1', true))).toBe(true);
    expect(installedFromName(frameName('f1'))).toBe(false);
    expect(frameIdFromName('stripe-iframe')).toBeNull();
    expect(frameIdFromName('ava-frame:')).toBeNull();
  });
});

describe('parsers copy only what they know', () => {
  it('drops extra fields and returns a fresh object', () => {
    const input = { ...base, type: 'scroll', x: 1, y: 2, extra: 'x' };
    const out = parseFrameMessage(input);
    expect(out).toEqual({ ...base, type: 'scroll', x: 1, y: 2 });
    expect(out).not.toBe(input);
    const canvas = parseCanvasMessage({ ...base, type: 'hover', x: 1, y: 2, evil: {} });
    expect(canvas).toEqual({ ...base, type: 'hover', x: 1, y: 2 });
    const hovered = parseFrameMessage({
      ...base,
      type: 'hovered',
      facts: { ...facts, extra: 1, rect: { ...facts.rect, z: 1 } },
    });
    expect(hovered).toEqual({ ...base, type: 'hovered', facts });
  });

  it('does not copy prototype-polluting attribute keys', () => {
    const attributes = JSON.parse('{"__proto__":"x","constructor":"y","prototype":"z","id":"ok"}');
    const out = parseFrameMessage({ ...base, type: 'hovered', facts: { ...facts, attributes } });
    expect(out).not.toBeNull();
    if (out?.type !== 'hovered' || !out.facts) throw new Error('unexpected');
    expect(Object.keys(out.facts.attributes)).toEqual(['id']);
    expect(Object.getPrototypeOf(out.facts.attributes)).toBeNull();
    const rects = JSON.parse('{"__proto__":null,"a":null}');
    const anchors = parseFrameMessage({ ...base, type: 'anchors', rects });
    if (anchors?.type !== 'anchors') throw new Error('unexpected');
    expect(Object.keys(anchors.rects)).toEqual(['a']);
  });

  it('rejects what passes a cap', () => {
    const hovered = (patch: object) => parseFrameMessage({ ...base, type: 'hovered', facts: { ...facts, ...patch } });
    expect(hovered({ owners: Array(6).fill('A') })).not.toBeNull();
    expect(hovered({ owners: Array(7).fill('A') })).toBeNull();
    expect(hovered({ text: 'x'.repeat(2000) })).not.toBeNull();
    expect(hovered({ text: 'x'.repeat(2001) })).toBeNull();
    const attrs = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i}`, 'v']));
    expect(hovered({ attributes: attrs(64) })).not.toBeNull();
    expect(hovered({ attributes: attrs(65) })).toBeNull();
    expect(hovered({ attributes: { a: 'x'.repeat(1001) } })).toBeNull();
    const anchors = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, path: 'p' }));
    expect(parseCanvasMessage({ ...base, type: 'track', anchors: anchors(500) })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'track', anchors: anchors(501) })).toBeNull();
    const captured = (png: string) =>
      parseFrameMessage({ ...base, type: 'captured', requestId: 'r', png, width: 1, height: 1 });
    expect(captured('x'.repeat(25_000_000))).not.toBeNull();
    expect(captured('x'.repeat(25_000_001))).toBeNull();
  });

  it('reads how an element looks, only as it should be', () => {
    const theme = { spacing: 4, text: { sm: 14 }, radius: {}, colors: { surface: 'rgb(0, 0, 0)' } };
    const look = {
      style: { 'font-size': '14px' },
      classes: ['p-4', 'md:p-8'],
      active: ['p-4'],
      trail: [{ tag: 'h1', classes: ['p-4'] }],
      text: null,
      rootOf: 0,
      mobileFirst: false,
      theme,
    };
    const inspected = (patch: object) =>
      parseFrameMessage({ ...base, type: 'inspected', path: 'h1', look: { ...look, ...patch } });
    expect(inspected({ evil: 1 })).toEqual({ ...base, type: 'inspected', path: 'h1', look });
    expect(parseFrameMessage({ ...base, type: 'inspected', path: 'h1', look: null })).not.toBeNull();
    expect(inspected({ theme: { ...theme, text: { sm: 'x' } } })).toBeNull();
    expect(inspected({ theme: null })).toBeNull();
    expect(inspected({ trail: [{ tag: 'h1' }] })).toBeNull();
    expect(inspected({ text: 'x'.repeat(2001) })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'kept', took: 'yes' })).toBeNull();
    expect(parseFrameMessage({ ...base, type: 'shown', evil: 1 })).toEqual({ ...base, type: 'shown' });
    expect(parseCanvasMessage({ ...base, type: 'preview', style: { width: '10px' } })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'preview', style: { width: 10 } })).toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'preview', style: null })).not.toBeNull();
    expect(parseCanvasMessage({ ...base, type: 'keep', classes: [1] })).toBeNull();
  });

  it('never throws on hostile shapes', () => {
    const hostile = [
      { ...base, type: 'hovered', facts: { layout: null, attributes: [] } },
      { ...base, type: 'track', anchors: [null, 1] },
      Object.create(null),
      { protocol: 'ava-frame/1', frameId: 'f', type: Symbol('x') },
      () => 1,
      5n,
    ];
    for (const h of hostile) {
      expect(() => parseFrameMessage(h)).not.toThrow();
      expect(() => parseCanvasMessage(h)).not.toThrow();
    }
  });
});
