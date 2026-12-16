import { describe, expect, test } from 'vitest';

import { addTwinChanges, cloneItems, groupOf, withTwins } from './twins';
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
    frame('a', { section: 's1', variant: 'A', z: 3 }),
    frame('a-phone', { section: 's1', variant: 'A', twinOf: 'a', width: 390, height: 844, x: 1520, z: 4 }),
    frame('live', { z: 7 }),
    frame('live-phone', { twinOf: 'live', width: 390, height: 844, z: 2 }),
  ],
  images: [
    {
      id: 'img',
      name: 'Moodboard',
      file: '.ava/design/assets/mood.png',
      x: 10,
      y: 10,
      width: 300,
      height: 200,
      z: 5,
      section: 's1',
    },
  ],
};

function ids() {
  let n = 0;
  return () => `n${++n}`;
}

const framesOf = (changes: Change[]) => changes.flatMap((c) => (c.op === 'addFrame' ? [c.frame] : []));
const imagesOf = (changes: Change[]) => changes.flatMap((c) => (c.op === 'addImage' ? [c.image] : []));

describe('twins', () => {
  test('withTwins and cloneItems keep twins with their main', () => {
    expect(groupOf(page, 'a-phone')).toEqual(['a', 'a-phone']);
    expect(groupOf(page, 'a')).toEqual(['a', 'a-phone']);
    expect(withTwins(page, ['live-phone', 'a'])).toEqual(['live', 'live-phone', 'a', 'a-phone']);

    const changes = cloneItems(page, withTwins(page, ['a']), { x: 0, y: 1200 }, ids());
    const [main, twin] = framesOf(changes);
    expect(main).toMatchObject({ id: 'n1', y: 1200, variant: 'A', section: 's1', z: 8 });
    expect(main?.twinOf).toBeUndefined();
    // Above everything on the page, its main below it.
    expect(twin).toMatchObject({ id: 'n2', twinOf: 'n1', x: 1520, y: 1200, z: 9 });
  });

  test('a twin copied without its main becomes a main', () => {
    const [copy] = framesOf(cloneItems(page, ['live-phone'], { x: 40, y: 40 }, ids()));
    expect(copy).toMatchObject({ id: 'n1', x: 40, y: 40, url: '/checkout' });
    expect(copy?.twinOf).toBeUndefined();
  });

  test('a section brings its frames and images into the copy', () => {
    const changes = cloneItems(page, ['s1'], { x: 0, y: 2000 }, ids());
    expect(changes[0]).toMatchObject({ op: 'addSection', page: 'p1', section: { id: 'n1', y: 2000 } });
    const frames = framesOf(changes);
    const images = imagesOf(changes);
    expect([...frames, ...images].map((i) => i.section)).toEqual(['n1', 'n1', 'n1']);
    expect(frames.find((f) => f.name === 'a-phone')).toMatchObject({ twinOf: frames.find((f) => f.name === 'a')?.id });
    expect(images[0]).toMatchObject({ x: 10, y: 2010 });
  });

  test('an id that is not a frame is its own group', () => {
    expect(groupOf(page, 'img')).toEqual(['img']);
    expect(withTwins(page, ['img', 's1'])).toEqual(['img', 's1']);
  });
});

describe('addTwinChanges', () => {
  test('a twin goes right of its group at the preset’s size, in its main’s section, which grows to hold it', () => {
    const changes = addTwinChanges(page, 'a', 'tablet', () => 'new');
    expect(changes).toEqual([
      {
        op: 'addFrame',
        page: 'p1',
        frame: {
          id: 'new',
          name: 'a · Tablet',
          url: '/checkout',
          x: 1990,
          y: 0,
          width: 834,
          height: 1194,
          z: 8,
          section: 's1',
          variant: 'A',
          twinOf: 'a',
        },
      },
      { op: 'updateSection', id: 's1', set: { height: 1258 } },
    ]);
  });

  test('a twin can show the page as an installed app', () => {
    const [add] = addTwinChanges(page, 'a', 'phone', () => 'new', true);
    expect(add).toMatchObject({ op: 'addFrame', frame: { name: 'a · App', installed: true, width: 390, height: 844 } });
  });

  test('what a twin would cover moves right with what follows, and so does the next section', () => {
    const crowded: Page = {
      ...page,
      sections: [
        { id: 's1', name: 'Variants', x: 0, y: 0, width: 3900, height: 1100 },
        { id: 's2', name: 'Next', x: 4000, y: 0, width: 600, height: 1100 },
      ],
      frames: [
        ...page.frames,
        frame('b', { section: 's1', x: 2000 }),
        frame('b-phone', { section: 's1', twinOf: 'b', width: 390, height: 844, x: 3500 }),
        frame('n', { section: 's2', x: 4100, width: 390 }),
      ],
    };
    const changes = addTwinChanges(crowded, 'a', 'phone', () => 'new', true).slice(1);
    expect(changes).toEqual([
      { op: 'updateFrame', id: 'b', set: { x: 2000 + 470 } },
      { op: 'updateFrame', id: 'b-phone', set: { x: 3500 + 470 } },
      { op: 'updateSection', id: 's1', set: { width: 3890 + 470 + 64 } },
      { op: 'updateSection', id: 's2', set: { x: 4000 + 524 } },
      { op: 'updateFrame', id: 'n', set: { x: 4100 + 524 } },
    ]);
  });

  test('a loose main’s twin is loose; a twin cannot have twins', () => {
    const [add] = addTwinChanges(page, 'live', 'desktop', () => 'new');
    expect(add).toMatchObject({ op: 'addFrame', frame: { twinOf: 'live', x: 1520, width: 1440, height: 900 } });
    expect(add?.op === 'addFrame' ? add.frame.section : 'x').toBeUndefined();
    expect(addTwinChanges(page, 'a-phone', 'tablet', () => 'new')).toEqual([]);
  });
});
