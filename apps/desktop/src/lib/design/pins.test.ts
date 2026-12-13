import { describe, expect, test } from 'vitest';

import { pinPoint } from './pins';
import type { Anchor, Frame } from './types';

const frame: Frame = { id: 'f', name: 'B', url: '/', x: 1000, y: 500, width: 390, height: 844, z: 0 };
const anchor: Anchor = { path: 'button.pay', owners: [], rect: { x: 20, y: 1200, width: 350, height: 48 } };

describe('pinPoint', () => {
  test('pinPoint follows the live rect and hides outside the viewport', () => {
    // Live: the element at (20, 600) in the viewport, 350 wide: the pin at its top right.
    expect(pinPoint(frame, anchor, { x: 20, y: 600, width: 350, height: 48 }, { x: 0, y: 0 })).toEqual({
      x: 1370,
      y: 1100,
    });
    // Stored: the document rect minus the scroll.
    expect(pinPoint(frame, anchor, null, { x: 0, y: 800 })).toEqual({ x: 1370, y: 900 });
    // Scrolled out of the viewport.
    expect(pinPoint(frame, anchor, null, { x: 0, y: 0 })).toBeNull();
    expect(pinPoint(frame, anchor, { x: 20, y: -100, width: 350, height: 48 }, { x: 0, y: 0 })).toBeNull();
  });

  test('a partly visible element keeps its pin inside the frame', () => {
    const wide = { x: -10, y: -10, width: 500, height: 100 };
    expect(pinPoint(frame, anchor, wide, { x: 0, y: 0 })).toEqual({ x: 1390, y: 500 });
  });
});
