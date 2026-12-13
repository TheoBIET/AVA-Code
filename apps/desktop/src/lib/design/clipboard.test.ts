import { describe, expect, test } from 'vitest';

import { CLIPBOARD_TYPE, copyItems, pasteItems, readItems } from './clipboard';

const pasteChanges = (...args: Parameters<typeof pasteItems>) => pasteItems(...args).changes;
import type { Change, Frame, Page } from './types';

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

const page: Page = {
  id: 'p1',
  name: 'Checkout',
  sections: [{ id: 's1', name: 'Variants', x: 0, y: 0, width: 3000, height: 1100 }],
  frames: [
    frame('a', { section: 's1', x: 64, y: 64, z: 1, variant: 'A' }),
    frame('a-phone', { section: 's1', twinOf: 'a', x: 1584, y: 64, width: 390, height: 844, z: 2, variant: 'A' }),
    frame('b', { x: 3200, y: 0, z: 3 }),
  ],
  images: [],
};

const other: Page = { id: 'p2', name: 'Home', sections: [], frames: [frame('h', { z: 9 })], images: [] };

function ids() {
  let n = 0;
  return () => `n${++n}`;
}

const addedFrames = (changes: Change[]) => changes.flatMap((c) => (c.op === 'addFrame' ? [c.frame] : []));

describe('the canvas clipboard', () => {
  test('copy then paste offsets by 40 and keeps twins together', () => {
    const text = copyItems(page, ['a']);
    expect(JSON.parse(text)).toMatchObject({ type: CLIPBOARD_TYPE, ids: ['a'] });
    const copied = readItems(text);
    expect(copied?.page.frames.map((f) => f.id)).toEqual(['a', 'a-phone']);
    if (!copied) throw new Error('copied');
    const changes = pasteChanges(page, copied, false, ids());
    expect(changes.every((c) => c.op === 'addFrame' && c.page === 'p1')).toBe(true);
    const [main, twin] = addedFrames(changes);
    expect(main).toMatchObject({ id: 'n1', x: 104, y: 104, section: 's1', variant: 'A', z: 4 });
    expect(twin).toMatchObject({ id: 'n2', x: 1624, y: 104, twinOf: 'n1', section: 's1', z: 5 });
    expect(pasteItems(page, copied, false, ids()).ids).toEqual(['n1']);
  });

  test('paste in place keeps the position; pasting on another page keeps it too', () => {
    const copied = readItems(copyItems(page, ['a']));
    if (!copied) throw new Error('copied');
    expect(addedFrames(pasteChanges(page, copied, true, ids()))[0]).toMatchObject({ x: 64, y: 64 });
    const elsewhere = pasteChanges(other, copied, false, ids());
    expect(elsewhere.every((c) => c.op === 'addFrame' && c.page === 'p2')).toBe(true);
    const [main, twin] = addedFrames(elsewhere);
    // Its section is not on that page: it lands loose, above the page's frames.
    expect(main).toMatchObject({ x: 64, y: 64, z: 10 });
    expect(main?.section).toBeUndefined();
    expect(twin).toMatchObject({ twinOf: main?.id, z: 11 });
  });

  test('a copied section brings what it holds', () => {
    const copied = readItems(copyItems(page, ['s1']));
    expect(copied?.page.sections.map((s) => s.id)).toEqual(['s1']);
    expect(copied?.page.frames.map((f) => f.id)).toEqual(['a', 'a-phone']);
  });

  test('hostile clipboard data in a good shape: unknown fields dropped, bad numbers refused, size capped', () => {
    const good = readItems(copyItems(page, ['b']));
    if (!good) throw new Error('good');
    const with_ = (frames: unknown[]) =>
      JSON.stringify({ type: CLIPBOARD_TYPE, page: { ...good.page, frames }, ids: ['b'] });
    const b = good.page.frames[0];
    // Extra fields are not carried into the canvas.
    const extra = readItems(with_([{ ...b, evil: '<script>', owners: ['x'], hidden: 'yes' }]));
    expect(extra?.page.frames[0]).toEqual({
      id: 'b',
      name: 'b',
      url: '/checkout',
      x: 3200,
      y: 0,
      width: 1440,
      height: 900,
      z: 3,
    });
    // NaN does not survive JSON; a string or a null in its place is refused.
    expect(readItems(with_([{ ...b, x: 'NaN' }]))).toBeNull();
    expect(readItems(with_([{ ...b, width: null }]))).toBeNull();
    // A twin of a frame that was not copied pastes as a main.
    const orphan = readItems(with_([{ ...b, twinOf: 'nobody' }]));
    if (!orphan) throw new Error('orphan');
    const [pasted] = addedFrames(pasteChanges(page, orphan, false, ids()));
    expect(pasted?.twinOf).toBeUndefined();
    // Too many items, or too much text, is not read at all.
    const many = Array.from({ length: 401 }, (_, i) => ({ ...b, id: `f${i}` }));
    expect(readItems(with_(many))).toBeNull();
    expect(readItems(`${with_([b])}${' '.repeat(2_000_001)}`)).toBeNull();
  });

  test('readItems refuses other clipboard text', () => {
    expect(readItems('hello')).toBeNull();
    expect(readItems('{"type":"something/1"}')).toBeNull();
    expect(readItems(JSON.stringify({ type: CLIPBOARD_TYPE, page: { id: 'p' }, ids: ['a'] }))).toBeNull();
    expect(readItems(JSON.stringify({ type: CLIPBOARD_TYPE, page, ids: ['nothing'] }))).toBeNull();
    expect(readItems('[1, 2]')).toBeNull();
  });
});
