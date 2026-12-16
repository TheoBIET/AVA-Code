import { describe, expect, test } from 'vitest';

import { sampleCanvas } from '../sampleData';
import { BrowserCanvases, demoServer, validateCanvas } from './browserCanvas';
import { frameSrc } from './frameUrl';
import type { CanvasState, Frame } from './types';

const frame = (id: string, over: Partial<Frame> = {}): Frame => ({
  id,
  name: id,
  url: '/checkout',
  x: 0,
  y: 0,
  width: 1440,
  height: 900,
  z: 1,
  ...over,
});

function ids() {
  let n = 0;
  return () => `id${++n}`;
}

describe('BrowserCanvases', () => {
  test('browserCanvas applies, undoes and refuses a twin of a twin', async () => {
    const emitted: CanvasState[] = [];
    const canvases = new BrowserCanvases({ emit: (s) => emitted.push(s), newId: ids() });
    const opened = canvases.open('/r');
    expect(opened).toMatchObject({ root: '/r', file: '/r/.ava/design/canvas.json', exists: false, revision: 0 });
    expect(opened.canvas.pages.map((p) => p.id)).toEqual(['page-1']);

    const added = canvases.apply('/r', 'you', 'Add frames', [
      { op: 'addFrame', page: 'page-1', frame: frame('main') },
      { op: 'addFrame', page: 'page-1', frame: frame('twin', { twinOf: 'main', width: 390, height: 844 }) },
    ]);
    expect(added).toMatchObject({ revision: 1, exists: true, canUndo: true, author: 'you', touched: ['main', 'twin'] });
    expect(emitted.at(-1)).toEqual(added);

    expect(() =>
      canvases.apply('/r', 'you', 'Bad', [
        { op: 'addFrame', page: 'page-1', frame: frame('third', { twinOf: 'twin' }) },
      ]),
    ).toThrow(/twin/);
    expect(() =>
      canvases.apply('/r', 'you', 'Bad', [{ op: 'addFrame', page: 'page-1', frame: frame('main') }]),
    ).toThrow(/twice/);
    expect(() =>
      canvases.apply('/r', 'you', 'Bad', [{ op: 'updateFrame', id: 'twin', set: { url: 'https://x.example/' } }]),
    ).toThrow(/path/);
    expect(canvases.open('/r').revision).toBe(1);

    // A main's new url goes to its twins.
    const moved = canvases.apply('/r', 'you', 'Url', [{ op: 'updateFrame', id: 'main', set: { url: '/cart' } }]);
    expect(moved.canvas.pages[0]?.frames.map((f) => f.url)).toEqual(['/cart', '/cart']);

    const undone = canvases.undo('/r');
    expect(undone.canvas.pages[0]?.frames.map((f) => f.url)).toEqual(['/checkout', '/checkout']);
    expect(undone).toMatchObject({ canRedo: true, label: 'Undo Url' });
    expect(canvases.redo('/r').canvas.pages[0]?.frames[0]?.url).toBe('/cart');
    expect(canvases.history('/r').map((h) => [h.label, h.undone])).toEqual([
      ['Add frames', false],
      ['Url', false],
    ]);

    // Removing a main takes its twins.
    const removed = canvases.apply('/r', 'you', 'Remove', [{ op: 'removeFrame', id: 'main' }]);
    expect(removed.canvas.pages[0]?.frames).toEqual([]);
    expect(() => canvases.redo('/r')).toThrow(/redo/);
  });

  test('addFrame gives the Desktop and Phone pair, side by side', () => {
    const canvases = new BrowserCanvases({ newId: ids() });
    const { state, ids: made } = canvases.addFrame('/r', { url: '/checkout' });
    expect(made).toEqual(['id1', 'id2']);
    const [main, twin] = state.canvas.pages[0]?.frames ?? [];
    expect(main).toMatchObject({ width: 1440, height: 900, x: 0, y: 0, name: '/checkout' });
    expect(twin).toMatchObject({ width: 390, height: 844, x: 1520, twinOf: 'id1', name: '/checkout · Phone' });
  });

  test('a seeded root starts from its canvas', () => {
    const canvases = new BrowserCanvases({ seed: (root) => (root === '/demo' ? sampleCanvas() : null) });
    expect(canvases.open('/demo').canvas.pages[0]?.name).toBe('Checkout');
    expect(canvases.open('/other').canvas.pages[0]?.name).toBe('Page 1');
  });
});

test('peek reads an open canvas and opens nothing', () => {
  const seeded = new Set<string>();
  const canvases = new BrowserCanvases({ seed: (root) => (seeded.has(root) ? sampleCanvas() : null), newId: ids() });
  expect(canvases.peek('/r')).toBeNull();
  // Not opened by the peek: seeded later, it starts from its seed.
  seeded.add('/r');
  expect(canvases.open('/r').exists).toBe(true);
  expect(canvases.peek('/r')?.pages.length).toBe(sampleCanvas().pages.length);
});

describe('the sample canvas', () => {
  test('the sample canvas validates its picks and twins', () => {
    const canvas = sampleCanvas();
    expect(validateCanvas(canvas)).toBeNull();
    const page = canvas.pages[0];
    if (!page) throw new Error('no page');
    expect(page.name).toBe('Checkout');
    expect(page.sections.map((s) => s.name)).toEqual(['Checkout · 3 variants', 'Live']);
    const mains = page.frames.filter((f) => !f.twinOf);
    expect(mains.map((f) => [f.name, f.url, f.variant ?? null])).toEqual([
      ['A · Express', '/variants/checkout-a', 'A'],
      ['B · Steps', '/variants/checkout-b', 'B'],
      ['C · Summary first', '/variants/checkout-c', 'C'],
      ['Checkout', '/checkout', null],
    ]);
    for (const main of mains) {
      expect(main).toMatchObject({ width: 1440, height: 900 });
      const twins = page.frames.filter((f) => f.twinOf === main.id);
      expect(twins).toHaveLength(1);
      expect(twins[0]).toMatchObject({ width: 390, height: 844, url: main.url });
    }
    expect(Object.values(canvas.picks)).toEqual([mains[1]?.id]);
    expect(canvas.comments.map((c) => [c.author, c.body, c.resolved ?? false, c.capture ?? null])).toEqual([
      ['Inès', 'Apple Pay first on phone, please', false, null],
      ['Kai', 'Shipping line wraps at 390', false, null],
    ]);
    for (const c of canvas.comments) expect(c.anchor?.path).toBeTruthy();
  });

  test('validation refuses what Rust refuses', () => {
    const canvas = sampleCanvas();
    expect(validateCanvas({ ...canvas, pages: [] })).toMatch(/page/);
    const bad = structuredClone(canvas);
    const first = bad.pages[0]?.frames[0];
    if (first) first.width = 100;
    expect(validateCanvas(bad)).toMatch(/200/);
    const pick = structuredClone(canvas);
    pick.picks = { nope: 'x' };
    expect(validateCanvas(pick)).toMatch(/pick/);
  });
});

test('the demo server frames the demo pages for its own folder only', () => {
  const server = demoServer('/Users/jules/dev/halden-store');
  expect(server).toMatchObject({
    state: 'running',
    command: 'pnpm dev',
    upstream: 'http://localhost:3000',
    proxy: 'demo',
  });
  expect(frameSrc(server, '/Users/jules/dev/halden-store', '/variants/checkout-a')).toBe(
    '/design-demo/halden-store/variants/checkout-a.html',
  );
  expect(frameSrc(server, '/elsewhere', '/')).toBeNull();
});
