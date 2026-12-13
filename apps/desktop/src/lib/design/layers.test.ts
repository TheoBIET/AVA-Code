import { describe, expect, test } from 'vitest';

import {
  draftAfter,
  editedName,
  backChanges,
  flagChanges,
  frontChanges,
  layerRows,
  MAX_NAME,
  newPageName,
  renameChange,
  renameValue,
  reorderAfterChanges,
  reorderChanges,
} from './layers';
import type { Change, Frame, ImageRef, Page } from './types';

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

const image = (id: string, over: Partial<ImageRef> = {}): ImageRef => ({
  id,
  name: id,
  file: `.ava/design/assets/${id}.png`,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  z: 1,
  ...over,
});

/** s1 holds a (with its twin a2) and b, and an image; c, its twin and an image are loose. */
const page: Page = {
  id: 'p1',
  name: 'Checkout',
  sections: [
    { id: 's1', name: 'Variants', x: 0, y: 0, width: 4000, height: 1200 },
    { id: 's2', name: 'Empty', x: 0, y: 2000, width: 1000, height: 1000 },
  ],
  frames: [
    frame('a', { section: 's1', z: 1 }),
    frame('a2', { section: 's1', z: 2, twinOf: 'a', width: 390 }),
    frame('b', { section: 's1', z: 4 }),
    frame('c', { z: 5, y: 4000 }),
    frame('c2', { z: 6, y: 4000, twinOf: 'c', width: 390 }),
  ],
  images: [image('i1', { section: 's1', z: 3 }), image('i2', { z: 7, y: 6000 })],
};

/** The page once the batch's z, section, name and flag updates are applied (enough for these tests). */
function applied(p: Page, changes: Change[]): Page {
  const next = structuredClone(p);
  for (const c of changes) {
    if (c.op === 'updateFrame') {
      const f = next.frames.find((x) => x.id === c.id);
      if (!f) throw new Error(`no frame ${c.id}`);
      const { section, variant: _, ...rest } = c.set;
      Object.assign(f, rest);
      if (section === null) delete f.section;
      else if (section !== undefined) f.section = section;
    } else if (c.op === 'updateImage') {
      const i = next.images.find((x) => x.id === c.id);
      if (!i) throw new Error(`no image ${c.id}`);
      const { section, ...rest } = c.set;
      Object.assign(i, rest);
      if (section === null) delete i.section;
      else if (section !== undefined) i.section = section;
    } else if (c.op === 'updateSection') {
      const s = next.sections.find((x) => x.id === c.id);
      if (!s) throw new Error(`no section ${c.id}`);
      Object.assign(s, c.set);
    }
  }
  return next;
}

const boxOf = (p: Page, id: string) => {
  const item = [...p.sections, ...p.frames, ...p.images].find((i) => i.id === id);
  if (!item) throw new Error(`no ${id}`);
  return item;
};
const holds = (p: Page, section: string, id: string) => {
  const s = boxOf(p, section);
  const i = boxOf(p, id);
  return i.x >= s.x && i.y >= s.y && i.x + i.width <= s.x + s.width && i.y + i.height <= s.y + s.height;
};
const inAnySection = (p: Page, id: string) => {
  const i = boxOf(p, id);
  const mid = { x: i.x + i.width / 2, y: i.y + i.height / 2 };
  return p.sections.some((s) => mid.x >= s.x && mid.x <= s.x + s.width && mid.y >= s.y && mid.y <= s.y + s.height);
};

const zOf = (p: Page, id: string) => [...p.frames, ...p.images].find((i) => i.id === id)?.z ?? Number.NaN;

describe('layerRows', () => {
  test('layerRows nests frames and twins under their section, top-most first', () => {
    const rows = layerRows(page).map((r) => [r.id, r.depth, r.twinOf]);
    expect(rows).toEqual([
      ['s1', 0, null],
      ['b', 1, null],
      ['i1', 1, null],
      ['a', 1, null],
      ['a2', 2, 'a'],
      ['s2', 0, null],
      ['i2', 0, null],
      ['c', 0, null],
      ['c2', 1, 'c'],
    ]);
  });

  test('carries kinds, names and the flags', () => {
    const p: Page = {
      ...page,
      sections: [{ id: 's1', name: 'Variants', x: 0, y: 0, width: 4000, height: 1200, hidden: true }],
      frames: [frame('a', { section: 's1', locked: true, name: 'A · Express' })],
      images: [],
    };
    expect(layerRows(p)).toEqual([
      { id: 's1', kind: 'section', name: 'Variants', depth: 0, hidden: true, locked: false, twinOf: null },
      { id: 'a', kind: 'frame', name: 'A · Express', depth: 1, hidden: false, locked: true, twinOf: null },
    ]);
  });
});

describe('reorderChanges', () => {
  test('reorderChanges moves a frame out of a section and above another', () => {
    // Above c in the list: out of s1, between c's group and the image above it.
    const next = applied(page, reorderChanges(page, 'b', 'c'));
    const b = next.frames.find((f) => f.id === 'b');
    expect(b?.section).toBeUndefined();
    expect(zOf(next, 'b')).toBeGreaterThan(zOf(next, 'c2'));
    expect(zOf(next, 'b')).toBeLessThan(zOf(next, 'i2'));
    const rows = layerRows(next).map((r) => r.id);
    expect(rows.indexOf('b')).toBe(rows.indexOf('c') - 1);
  });

  test('moves a main with its twins into a section, on top of it', () => {
    const next = applied(page, reorderChanges(page, 'c', 's1'));
    expect(next.frames.find((f) => f.id === 'c')?.section).toBe('s1');
    expect(next.frames.find((f) => f.id === 'c2')?.section).toBe('s1');
    expect(layerRows(next).map((r) => r.id)).toEqual(['s1', 'c', 'c2', 'b', 'i1', 'a', 'a2', 's2', 'i2']);
  });

  test('a group moved into a section from the layers lands in its box, right of its frames; the section grows', () => {
    const next = applied(page, reorderChanges(page, 'c', 's1'));
    const c = boxOf(next, 'c');
    const c2 = boxOf(next, 'c2');
    expect(holds(next, 's1', 'c')).toBe(true);
    expect(holds(next, 's1', 'c2')).toBe(true);
    // Right of the section's frames (they end at 1440), past them by the duplicate gap.
    expect(c.x).toBe(1520);
    expect(c.y).toBe(0);
    // The twin keeps its place beside its main.
    expect(c2.x - c.x).toBe(0);
    // s2 is small: a frame put in it makes it grow around it.
    const into = applied(page, reorderChanges(page, 'b', 's2'));
    expect(holds(into, 's2', 'b')).toBe(true);
    expect(boxOf(into, 's2').width).toBeGreaterThan(1000);
  });

  test('a group moved to the loose list from a section lands outside every section', () => {
    const next = applied(page, reorderChanges(page, 'b', 'c'));
    expect(inAnySection(next, 'b')).toBe(false);
    // Already where it belongs: it stays put.
    const stay = reorderChanges(page, 'a', 'b');
    expect(stay.some((c) => c.op === 'updateFrame' && c.set.x !== undefined)).toBe(false);
  });

  test('reorderAfterChanges puts a row last in the list of the row it follows', () => {
    const next = applied(page, reorderAfterChanges(page, 'c', 'a'));
    expect(next.frames.find((f) => f.id === 'c')?.section).toBe('s1');
    expect(
      layerRows(next)
        .map((r) => r.id)
        .slice(0, 7),
    ).toEqual(['s1', 'b', 'i1', 'a', 'a2', 'c', 'c2']);
    expect(reorderAfterChanges(page, 'a', 'a2')).toEqual([]);
  });

  test('to the end of the list: loose, below the other loose items', () => {
    const next = applied(page, reorderChanges(page, 'i1', null));
    expect(next.images.find((i) => i.id === 'i1')?.section).toBeUndefined();
    expect(layerRows(next).map((r) => r.id)).toEqual(['s1', 'b', 'a', 'a2', 's2', 'i2', 'c', 'c2', 'i1']);
  });

  test('within a section only the stacking changes', () => {
    const changes = reorderChanges(page, 'a', 'b');
    expect(changes.every((c) => c.op !== 'updateFrame' || c.set.section === undefined)).toBe(true);
    expect(
      layerRows(applied(page, changes))
        .map((r) => r.id)
        .slice(0, 5),
    ).toEqual(['s1', 'a', 'a2', 'b', 'i1']);
  });

  test('a picked frame leaving its section is unpicked first', () => {
    const changes = reorderChanges(page, 'b', 'c', { s1: 'b' });
    expect(changes[0]).toEqual({ op: 'setPick', section: 's1', frame: null });
  });

  test('sections, twins and drops on itself change nothing', () => {
    expect(reorderChanges(page, 's1', null)).toEqual([]);
    expect(reorderChanges(page, 'a2', 'c')).toEqual([]);
    expect(reorderChanges(page, 'a', 'a2')).toEqual([]);
    expect(reorderChanges(page, 'nope', 'c')).toEqual([]);
  });
});

describe('front and back', () => {
  test('frontChanges puts the selection above every other frame and image', () => {
    const next = applied(page, frontChanges(page, ['a']));
    const others = [...next.frames, ...next.images].filter((i) => i.id !== 'a' && i.id !== 'a2');
    const top = Math.max(...others.map((i) => i.z));
    expect(zOf(next, 'a')).toBeGreaterThan(top);
    // Its twin goes along and stays above it.
    expect(zOf(next, 'a2')).toBeGreaterThan(zOf(next, 'a'));
  });

  test('backChanges puts the selection under every other frame and image, z kept above 0', () => {
    const next = applied(page, backChanges(page, ['i2']));
    const zs = [...next.frames, ...next.images].map((i) => i.z);
    expect(zOf(next, 'i2')).toBe(Math.min(...zs));
    expect(Math.min(...zs)).toBeGreaterThanOrEqual(1);
  });

  test('a section brings its content; nothing to do when already on top', () => {
    const next = applied(page, frontChanges(page, ['s1']));
    for (const id of ['a', 'a2', 'b', 'i1']) expect(zOf(next, id)).toBeGreaterThan(zOf(next, 'i2'));
    expect(frontChanges(page, ['i2'])).toEqual([]);
  });
});

describe('renaming', () => {
  test('renameValue trims, caps at the Rust limit and says null for nothing to do', () => {
    expect(renameValue('  Hero  ', 'Old')).toBe('Hero');
    expect(renameValue('   ', 'Old')).toBeNull();
    expect(renameValue('Old', 'Old')).toBeNull();
    expect(renameValue('a\tb\nc', 'Old')).toBe('a b c');
    const long = 'é'.repeat(MAX_NAME + 20);
    expect([...(renameValue(long, 'Old') ?? '')].length).toBe(MAX_NAME);
    // Counted in characters, as Rust does, not UTF-16 units.
    expect([...(renameValue('😀'.repeat(MAX_NAME + 1), 'Old') ?? '')].length).toBe(MAX_NAME);
  });

  test('renameChange names the right kind', () => {
    expect(renameChange(page, 's1', 'Hero')).toEqual({ op: 'updateSection', id: 's1', set: { name: 'Hero' } });
    expect(renameChange(page, 'b', 'Hero')).toEqual({ op: 'updateFrame', id: 'b', set: { name: 'Hero' } });
    expect(renameChange(page, 'i1', 'Hero')).toEqual({ op: 'updateImage', id: 'i1', set: { name: 'Hero' } });
    expect(renameChange(page, 'nope', 'Hero')).toBeNull();
  });
});

describe('flags and pages', () => {
  test('flagChanges toggles hidden or locked on one item', () => {
    expect(flagChanges(page, 's1', 'hidden')).toEqual([{ op: 'updateSection', id: 's1', set: { hidden: true } }]);
    const locked: Page = { ...page, frames: [frame('a', { locked: true })] };
    expect(flagChanges(locked, 'a', 'locked')).toEqual([{ op: 'updateFrame', id: 'a', set: { locked: false } }]);
    expect(flagChanges(page, 'nope', 'locked')).toEqual([]);
    // A frame's twins go with it, from the main or from a twin.
    expect(flagChanges(page, 'a', 'locked')).toEqual([
      { op: 'updateFrame', id: 'a', set: { locked: true } },
      { op: 'updateFrame', id: 'a2', set: { locked: true } },
    ]);
    expect(flagChanges(page, 'a2', 'hidden')).toEqual([
      { op: 'updateFrame', id: 'a', set: { hidden: true } },
      { op: 'updateFrame', id: 'a2', set: { hidden: true } },
    ]);
  });

  test('newPageName counts up past the names taken', () => {
    expect(newPageName([{ name: 'Checkout' }])).toBe('Page 2');
    expect(newPageName([{ name: 'Page 1' }, { name: 'Page 2' }])).toBe('Page 3');
    expect(newPageName([{ name: 'Page 1' }, { name: 'Page 3' }])).toBe('Page 4');
  });
});

describe('editedName', () => {
  test('a field closed without a change says nothing, so a rename made meanwhile by an agent stays', () => {
    expect(editedName('A', 'A')).toBeNull();
    expect(editedName(null, 'A')).toBeNull();
    expect(editedName('B', 'A')).toBe('B');
  });
});

describe('draftAfter', () => {
  test('a field follows a new value unless the user has typed in it', () => {
    // Untouched: the agent's new URL shows.
    expect(draftAfter('/cart', '/cart', '/checkout')).toBe('/checkout');
    // Being typed: the user's text stays.
    expect(draftAfter('/car', '/cart', '/checkout')).toBe('/car');
  });
});
