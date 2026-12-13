import { describe, expect, it } from 'vitest';

import { EDGE_MARGIN, intersects, place, pointRect, shiftInside } from './placement';

const viewport = { width: 1000, height: 700 };
const tip = { width: 120, height: 28 };

describe('place', () => {
  it('centres under the anchor when there is room', () => {
    const anchor = { left: 440, top: 100, width: 40, height: 20 };
    expect(place(anchor, tip, { viewport, offset: 6 })).toEqual({ left: 400, top: 126, side: 'bottom' });
  });

  it('flips above when the bottom of the window has no room', () => {
    // The sidebar's account, at the very bottom.
    const anchor = { left: 20, top: 670, width: 24, height: 24 };
    const at = place(anchor, tip, { viewport, offset: 8 });
    expect(at.side).toBe('top');
    expect(at.top).toBe(670 - 8 - 28);
  });

  it('slides along the edge to stay 8 px inside the window', () => {
    // The right-most toolbar button.
    const right = place({ left: 975, top: 10, width: 20, height: 20 }, tip, { viewport });
    expect(right.left).toBe(viewport.width - tip.width - EDGE_MARGIN);
    // A tab near the left edge.
    const left = place({ left: 2, top: 10, width: 20, height: 20 }, tip, { viewport });
    expect(left.left).toBe(EDGE_MARGIN);
  });

  it('flips to the left of a rail icon at the right edge', () => {
    const anchor = { left: 950, top: 300, width: 40, height: 40 };
    const at = place(anchor, tip, { viewport, side: 'right', offset: 10 });
    expect(at).toEqual({ left: 950 - 10 - 120, top: 306, side: 'left' });
  });

  it('opens a context menu right of the pointer, or left of it, and slides it up from the bottom', () => {
    const menu = { width: 220, height: 300 };
    expect(place(pointRect(100, 100), menu, { viewport, side: 'right', align: 'start', offset: 0 })).toEqual({
      left: 100,
      top: 100,
      side: 'right',
    });
    const corner = place(pointRect(900, 650), menu, { viewport, side: 'right', align: 'start', offset: 0 });
    expect(corner).toEqual({ left: 680, top: viewport.height - menu.height - EDGE_MARGIN, side: 'left' });
  });

  it('keeps off the browser views when another side fits', () => {
    // A tab right above a browser view: below would land on the page.
    const anchor = { left: 400, top: 100, width: 40, height: 24 };
    const browser = { left: 300, top: 130, width: 700, height: 570 };
    const at = place(anchor, tip, { viewport, avoid: [browser] });
    expect(at.side).toBe('top');
    expect(intersects({ ...tip, left: at.left, top: at.top }, browser)).toBe(false);
  });

  it('still shows on the side asked when no side keeps clear of the browser', () => {
    const anchor = { left: 400, top: 300, width: 40, height: 24 };
    const browser = { left: 0, top: 0, width: 1000, height: 700 };
    expect(place(anchor, tip, { viewport, avoid: [browser] }).side).toBe('bottom');
  });

  it('holds a box larger than the window at its start', () => {
    const at = place({ left: 10, top: 10, width: 10, height: 10 }, { width: 2000, height: 50 }, { viewport });
    expect(at.left).toBe(EDGE_MARGIN);
  });
});

describe('shiftInside', () => {
  it('moves a popover back inside by what it overflows', () => {
    expect(shiftInside({ left: 900, top: 650, width: 320, height: 100 }, viewport)).toEqual({ dx: -228, dy: -58 });
  });

  it('leaves a popover already inside alone', () => {
    expect(shiftInside({ left: 100, top: 100, width: 320, height: 100 }, viewport)).toEqual({ dx: 0, dy: 0 });
  });
});

describe('intersects', () => {
  it('does not count touching edges', () => {
    const a = { left: 0, top: 0, width: 10, height: 10 };
    expect(intersects(a, { left: 10, top: 0, width: 10, height: 10 })).toBe(false);
    expect(intersects(a, { left: 9, top: 9, width: 10, height: 10 })).toBe(true);
  });
});
