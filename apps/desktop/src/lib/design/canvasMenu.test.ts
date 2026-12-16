import { describe, expect, test } from 'vitest';

import { menuEntries } from './canvasMenu';
import type { Page } from './types';

const page: Page = {
  id: 'p1',
  name: 'Checkout',
  sections: [
    { id: 's1', name: 'Variants', x: 0, y: 0, width: 4000, height: 1200 },
    { id: 's2', name: 'Empty', x: 0, y: 2000, width: 1000, height: 1000 },
  ],
  frames: [{ id: 'f1', name: 'Desktop', url: '/', x: 0, y: 0, width: 1440, height: 900, z: 1, section: 's1' }],
  images: [{ id: 'i1', name: 'Ref', file: '.ava/design/assets/a.png', x: 0, y: 0, width: 10, height: 10, z: 2 }],
};

describe('the canvas menu', () => {
  test('on the empty canvas: paste and select all', () => {
    expect(menuEntries(page, [])).toEqual(['paste', 'selectAll']);
  });

  test('on an image: everything, delete last', () => {
    expect(menuEntries(page, ['i1'])).toEqual([
      'copy',
      'paste',
      'duplicate',
      'separator',
      'rename',
      'separator',
      'bringToFront',
      'sendToBack',
      'separator',
      'delete',
    ]);
  });

  test('on one frame: comment here, capture it and open it in the browser too', () => {
    expect(menuEntries(page, ['f1'])).toEqual([
      'copy',
      'paste',
      'duplicate',
      'separator',
      'commentHere',
      'capturePng',
      'openInBrowser',
      'separator',
      'rename',
      'separator',
      'bringToFront',
      'sendToBack',
      'separator',
      'delete',
    ]);
    // Several frames: none of the three.
    const two = { ...page, frames: [...page.frames, ...page.frames.map((f) => ({ ...f, id: 'f2' }))] };
    expect(menuEntries(two, ['f1', 'f2'])).not.toContain('capturePng');
  });

  test('on a section: its stacking comes with its frames', () => {
    expect(menuEntries(page, ['s1'])).toContain('bringToFront');
    // An empty section has nothing to stack.
    expect(menuEntries(page, ['s2'])).toEqual([
      'copy',
      'paste',
      'duplicate',
      'separator',
      'rename',
      'separator',
      'delete',
    ]);
  });

  test('on several items: no rename', () => {
    expect(menuEntries(page, ['f1', 'i1'])).toEqual([
      'copy',
      'paste',
      'duplicate',
      'separator',
      'bringToFront',
      'sendToBack',
      'separator',
      'delete',
    ]);
  });
});
