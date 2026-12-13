import { describe, expect, test } from 'vitest';

import {
  alignChanges,
  copyChanges,
  deleteChanges,
  distributeChanges,
  duplicateOffset,
  isHidden,
  isLocked,
  isSelectable,
  itemsLabel,
  marqueeSelect,
  measureTargets,
  keepUnflipped,
  moveChanges,
  movingIds,
  resizePreview,
  selectAllIds,
  selectionBounds,
  snapMove,
  snapResizePoint,
  snapTargets,
  toggleId,
} from './selection';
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
  sections: [
    { id: 's1', name: 'Variants', x: 0, y: 0, width: 3000, height: 1100 },
    { id: 's2', name: 'Live', x: 0, y: 1300, width: 3000, height: 1100 },
  ],
  frames: [
    frame('a', { name: 'Desktop', section: 's1', x: 64, y: 64, z: 1 }),
    frame('a-phone', { section: 's1', twinOf: 'a', x: 1584, y: 64, width: 390, height: 844, z: 2 }),
    frame('b', { x: 3200, y: 0, z: 3 }),
    frame('lock', { x: 5000, y: 0, z: 5, locked: true }),
  ],
  images: [
    { id: 'img', name: 'Mood', file: 'm.png', x: 2100, y: 64, width: 300, height: 200, z: 4, section: 's1' },
    { id: 'ghost', name: 'Ghost', file: 'g.png', x: 3300, y: 50, width: 100, height: 100, z: 6, hidden: true },
  ],
};
const picks = { s1: 'a' };

function ids() {
  let n = 0;
  return () => `n${++n}`;
}

const addedFrames = (changes: Change[]) => changes.flatMap((c) => (c.op === 'addFrame' ? [c.frame] : []));

describe('selecting', () => {
  test('a marquee takes the frames and images it touches, a section only when it holds all of it', () => {
    expect(marqueeSelect(page, { x: 1000, y: 100, width: 2500, height: 100 })).toEqual(['a', 'a-phone', 'b', 'img']);
    // Locked and hidden items are left out.
    expect(marqueeSelect(page, { x: 3250, y: 0, width: 2000, height: 100 })).toEqual(['b']);
    // A whole section: its frames and images come with it, so they are not picked on their own.
    expect(marqueeSelect(page, { x: -10, y: -10, width: 3100, height: 1200 })).toEqual(['s1']);
  });

  test('a hidden or locked section hides or locks its content; locked items are still snapped to', () => {
    const locked: Page = { ...page, sections: page.sections.map((s) => (s.id === 's1' ? { ...s, locked: true } : s)) };
    expect(isLocked(locked, { section: 's1' })).toBe(true);
    expect(isLocked(locked, {})).toBe(false);
    expect(marqueeSelect(locked, { x: 1000, y: 100, width: 2500, height: 100 })).toEqual(['b']);
    expect(selectAllIds(locked)).toEqual(['s2', 'b']);
    expect(snapTargets(locked, new Set()).length).toBe(7);
    const hidden: Page = { ...page, sections: page.sections.map((s) => (s.id === 's1' ? { ...s, hidden: true } : s)) };
    expect(isHidden(hidden, { section: 's1' })).toBe(true);
    // Neither s1 nor its three items, nor the hidden image: s2, b and the locked frame.
    expect(snapTargets(hidden, new Set()).length).toBe(3);
  });

  test('a locked or hidden main locks or hides its twins: they cannot be selected, moved or deleted alone', () => {
    const locked: Page = { ...page, frames: page.frames.map((f) => (f.id === 'a' ? { ...f, locked: true } : f)) };
    const twin = locked.frames.find((f) => f.id === 'a-phone');
    expect(twin && isLocked(locked, twin)).toBe(true);
    expect(twin && isSelectable(locked, twin)).toBe(false);
    expect(marqueeSelect(locked, { x: 1000, y: 100, width: 2500, height: 100 })).toEqual(['b', 'img']);
    expect(moveChanges(locked, picks, { 'a-phone': { x: 10, y: 0 } })).toEqual([]);
    // Deleting the twin leaves the locked main (and so the twin) alone.
    expect(deleteChanges(locked, ['a-phone'])).toEqual([]);
    const hidden: Page = { ...page, frames: page.frames.map((f) => (f.id === 'a' ? { ...f, hidden: true } : f)) };
    const ghost = hidden.frames.find((f) => f.id === 'a-phone');
    expect(ghost && isHidden(hidden, ghost)).toBe(true);
  });

  test('shift-click toggles, select all takes the top-level items', () => {
    expect(toggleId(['a', 'b'], 'a')).toEqual(['b']);
    expect(toggleId(['b'], 'a')).toEqual(['b', 'a']);
    expect(selectAllIds(page)).toEqual(['s1', 's2', 'b']);
  });

  test('the selection bounds and its label', () => {
    expect(selectionBounds(page, ['a', 'b'])).toEqual({ x: 64, y: 0, width: 4576, height: 964 });
    expect(selectionBounds(page, [])).toBeNull();
    expect(itemsLabel(page, ['a'])).toBe('Desktop');
    expect(itemsLabel(page, ['a', 'b'])).toBe('2 frames');
    expect(itemsLabel(page, ['s1', 's2'])).toBe('2 sections');
    expect(itemsLabel(page, ['a', 'img'])).toBe('2 items');
  });
});

describe('moving', () => {
  test('what moves: twins with their main, a section with its frames and images', () => {
    expect(movingIds(page, ['a-phone'])).toEqual(['a', 'a-phone']);
    expect(movingIds(page, ['s1'])).toEqual(['s1', 'a', 'a-phone', 'img']);
  });

  test('a frame moves with its twin in one batch', () => {
    expect(moveChanges(page, picks, { a: { x: 10, y: 5 } })).toEqual([
      { op: 'updateFrame', id: 'a', set: { x: 74, y: 69 } },
      { op: 'updateFrame', id: 'a-phone', set: { x: 1594, y: 69 } },
    ]);
  });

  test('a frame dropped inside a section joins it', () => {
    expect(moveChanges(page, picks, { b: { x: -3100, y: 1400 } })).toEqual([
      { op: 'updateFrame', id: 'b', set: { x: 100, y: 1400, section: 's2' } },
    ]);
  });

  test('a picked frame dragged out of its section leaves it, its pick dropped first', () => {
    expect(moveChanges(page, picks, { a: { x: 0, y: 3000 } })).toEqual([
      { op: 'setPick', section: 's1', frame: null },
      { op: 'updateFrame', id: 'a', set: { x: 64, y: 3064, section: null } },
      { op: 'updateFrame', id: 'a-phone', set: { x: 1584, y: 3064, section: null } },
    ]);
  });

  test('a section moved moves its frames and images, which stay in it', () => {
    expect(moveChanges(page, picks, { s1: { x: 0, y: 100 } })).toEqual([
      { op: 'updateSection', id: 's1', set: { x: 0, y: 100 } },
      { op: 'updateFrame', id: 'a', set: { x: 64, y: 164 } },
      { op: 'updateFrame', id: 'a-phone', set: { x: 1584, y: 164 } },
      { op: 'updateImage', id: 'img', set: { x: 2100, y: 164 } },
    ]);
  });

  test('align moves each twin group as one, distribute needs three', () => {
    expect(alignChanges(page, picks, ['a', 'b'], 'top')).toEqual([
      { op: 'updateFrame', id: 'a', set: { x: 64, y: 0 } },
      { op: 'updateFrame', id: 'a-phone', set: { x: 1584, y: 0 } },
    ]);
    // The phone twin is selected with its main: still one unit, which lines up with b's left. Align never changes
    // a section: b stays loose though it now sits over s1.
    expect(alignChanges(page, picks, ['a', 'a-phone', 'b'], 'left')).toEqual([
      { op: 'updateFrame', id: 'b', set: { x: 64, y: 0 } },
    ]);
    expect(distributeChanges(page, picks, ['a', 'b'], 'x')).toEqual([]);
    // a group 64..1974, img 2100..2400, b 3200..4640: 4576 wide, 3650 of items, 463 between each.
    expect(distributeChanges(page, picks, ['a', 'img', 'b'], 'x')).toEqual([
      { op: 'updateImage', id: 'img', set: { x: 2437, y: 64 } },
    ]);
  });

  test('align and distribute write whole pixels', () => {
    const odd: Page = {
      id: 'p',
      name: 'P',
      sections: [],
      frames: [],
      images: [
        { id: 'i1', name: 'I1', file: '1.png', x: 0, y: 0, width: 100, height: 10, z: 1 },
        { id: 'i2', name: 'I2', file: '2.png', x: 0, y: 50, width: 101, height: 10, z: 2 },
        { id: 'i3', name: 'I3', file: '3.png', x: 0, y: 101, width: 10, height: 10, z: 3 },
      ],
    };
    // The middle of 0..101 for a 100 wide box is 0.5.
    expect(alignChanges(odd, {}, ['i1', 'i2'], 'hcenter')).toEqual([
      { op: 'updateImage', id: 'i1', set: { x: 1, y: 0 } },
    ]);
    // 0..111 with 30 of heights: 40.5 between each.
    expect(distributeChanges(odd, {}, ['i1', 'i2', 'i3'], 'y')).toEqual([
      { op: 'updateImage', id: 'i2', set: { x: 0, y: 51 } },
    ]);
  });

  test('snapping within 6 screen pixels, guides and what to measure against', () => {
    const targets = snapTargets(page, new Set(movingIds(page, ['b'])));
    expect(targets).not.toContainEqual(expect.objectContaining({ x: 3200 }));
    // b dragged 4 world px right of the section's right edge: at 200 % that is 8 screen px, too far; at 50 %, 2.
    const moving = { x: 3004, y: 0, width: 1440, height: 900 };
    expect(snapMove(moving, targets, 2).dx).toBe(0);
    const snapped = snapMove(moving, targets, 0.5);
    expect(snapped.dx).toBe(-4);
    expect(snapped.guides).toContainEqual(expect.objectContaining({ axis: 'x', at: 3000 }));
    // Inside a section, the gaps are to its frames and its edges.
    const inside = measureTargets(page, new Set(['img']), { x: 2100, y: 64, width: 300, height: 200 });
    expect(inside.container).toEqual(page.sections[0]);
    expect(inside.others).toHaveLength(2);
  });
});

describe('resizing', () => {
  test('a frame clamps to 200..4096 and keeps the edge across from the handle', () => {
    const a = page.frames[0];
    if (!a) throw new Error('a');
    expect(resizePreview(page, ['a'], a, { ...a, width: 100 }, { x: 1, y: 1 })).toEqual({
      a: { x: 64, y: 64, width: 200, height: 900 },
    });
    expect(resizePreview(page, ['a'], a, { x: 1424, y: 64, width: 80, height: 900 }, { x: 0, y: 0.5 })).toEqual({
      a: { x: 1304, y: 64, width: 200, height: 900 },
    });
    expect(resizePreview(page, ['a'], a, { x: 64, y: 64, width: 9000, height: 900 }, { x: 1, y: 0.5 }).a?.width).toBe(
      4096,
    );
  });

  test('a main grown over its twin pushes the twin to its right', () => {
    const a = page.frames[0];
    if (!a) throw new Error('a');
    // a ends at 1504, its phone starts at 1584: 1600 wide, a reaches 1664 and the phone goes to 64 + 1600 + 80.
    expect(resizePreview(page, ['a'], a, { ...a, width: 1600 }, { x: 1, y: 0.5 })).toEqual({
      a: { x: 64, y: 64, width: 1600, height: 900 },
      'a-phone': { x: 1744, y: 64, width: 390, height: 844 },
    });
    // Not overlapping: the twin stays.
    expect(Object.keys(resizePreview(page, ['a'], a, { ...a, width: 1500 }, { x: 1, y: 0.5 }))).toEqual(['a']);
  });

  test('a handle dragged past the opposite edge stops there instead of flipping', () => {
    const r = { x: 100, y: 100, width: 300, height: 200 };
    expect(keepUnflipped(r, { x: 1, y: 1 }, { x: 50, y: 20 })).toEqual({ x: 101, y: 101 });
    expect(keepUnflipped(r, { x: 0, y: 0.5 }, { x: 900, y: 20 })).toEqual({ x: 399, y: 20 });
    expect(keepUnflipped(r, { x: 0, y: 0 }, { x: 150, y: 120 })).toEqual({ x: 150, y: 120 });
  });

  test('several items scale with the box', () => {
    const from = selectionBounds(page, ['img', 's2']);
    if (!from) throw new Error('bounds');
    // s2 0..3000 × 1300..2400 and img 2100..2400 × 64..264: the box 0..3000 × 64..2400, made twice as wide.
    const out = resizePreview(page, ['img', 's2'], from, { ...from, width: 6000 }, { x: 1, y: 0.5 });
    expect(out.s2).toEqual({ x: 0, y: 1300, width: 6000, height: 1100 });
    expect(out.img).toEqual({ x: 4200, y: 64, width: 600, height: 200 });
  });

  test('the dragged edge snaps to a line nearby', () => {
    const targets = snapTargets(page, new Set(['b']));
    // Dragging b's left edge to x 3003 at 100 %: the section's right edge (3000) is 3 px away.
    expect(snapResizePoint({ x: 3003, y: 517 }, { x: 0, y: 0.5 }, targets, 1)).toEqual({ x: 3000, y: 517 });
  });
});

describe('deleting', () => {
  test('a twin goes with its main, a section with its frames and images', () => {
    expect(deleteChanges(page, ['a-phone'])).toEqual([{ op: 'removeFrame', id: 'a' }]);
    expect(deleteChanges(page, ['a', 'a-phone', 'b'])).toEqual([
      { op: 'removeFrame', id: 'a' },
      { op: 'removeFrame', id: 'b' },
    ]);
    expect(deleteChanges(page, ['s1'])).toEqual([
      { op: 'removeFrame', id: 'a' },
      { op: 'removeImage', id: 'img' },
      { op: 'removeSection', id: 's1' },
    ]);
  });
});

describe('duplicating', () => {
  test('a duplicate goes to the right of the selection, past what is already there', () => {
    // b ends at 4640; 4720 would overlap the locked frame at 5000..6440, so it goes after it.
    expect(duplicateOffset(page, ['b'])).toEqual({ x: 3320, y: 0 });
    // The twin is part of what is placed (a's group spans 64..1974); img, b and the locked frame are in the way.
    expect(duplicateOffset(page, ['a'])).toEqual({ x: 6456, y: 0 });
  });

  test('a copy keeps its twin, selects the copies of the selection only, and settles into the section below', () => {
    const { changes, ids: copies } = copyChanges(page, ['a'], { x: 0, y: 1300 }, ids());
    const [main, twin] = addedFrames(changes);
    // Above everything on the page (the hidden image's 6 included).
    expect(main).toMatchObject({ id: 'n1', x: 64, y: 1364, section: 's2', z: 7 });
    expect(twin).toMatchObject({ id: 'n2', twinOf: 'n1', section: 's2', z: 8 });
    expect(copies).toEqual(['n1']);
    // Dropped where no section is, it is loose.
    const loose = addedFrames(copyChanges(page, ['a'], { x: 0, y: 5000 }, ids()).changes);
    expect(loose.map((f) => f.section)).toEqual([undefined, undefined]);
  });
});
