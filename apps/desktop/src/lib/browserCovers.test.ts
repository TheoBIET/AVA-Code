import { describe, expect, it, vi } from 'vitest';

import {
  TOAST_OFFSET,
  browserRects,
  cornerRect,
  coverBoxes,
  covered,
  onBrowserRects,
  setBrowserRect,
  toastCorner,
} from './browserCovers';

const viewport = { width: 1400, height: 900 };
const stack = { width: 356, height: 150 };

describe('covered', () => {
  const view = { left: 700, top: 80, width: 700, height: 790 };

  it('hides a view only under what overlaps it', () => {
    // A context menu in the file explorer, on the left.
    expect(covered(view, [{ left: 200, top: 300, width: 220, height: 240 }])).toBe(false);
    // The same menu opened at the split, spilling over the page.
    expect(covered(view, [{ left: 600, top: 300, width: 220, height: 240 }])).toBe(true);
  });

  it('counts a dialog by its backdrop: the whole window', () => {
    const [cover] = coverBoxes([
      {
        box: { left: 360, top: 108, width: 680, height: 400 },
        fixedParent: { left: 0, top: 0, width: viewport.width, height: viewport.height },
      },
    ]);
    expect(cover).toEqual({ left: 0, top: 0, width: viewport.width, height: viewport.height });
    expect(covered({ left: 1100, top: 600, width: 300, height: 270 }, cover ? [cover] : [])).toBe(true);
  });

  it('ignores what has no size (closed, display: none)', () => {
    expect(coverBoxes([{ box: { left: 10, top: 10, width: 0, height: 0 }, fixedParent: null }])).toEqual([]);
  });
});

describe('toastCorner', () => {
  it('stays bottom right with no browser showing', () => {
    expect(toastCorner(stack, viewport, [])).toBe('bottom-right');
  });

  it('moves to the bottom left when a browser fills the right of the window', () => {
    const view = { left: 700, top: 80, width: 700, height: 790 };
    expect(toastCorner(stack, viewport, [view])).toBe('bottom-left');
    expect(covered(cornerRect('bottom-left', stack, viewport), [view])).toBe(false);
  });

  it('goes to the top right when the browser fills the bottom of the window', () => {
    const view = { left: 0, top: 500, width: viewport.width, height: 370 };
    expect(toastCorner(stack, viewport, [view])).toBe('top-right');
  });

  it('stays bottom right when every corner is taken (the view then steps aside)', () => {
    const view = { left: 0, top: 0, width: viewport.width, height: viewport.height };
    expect(toastCorner(stack, viewport, [view])).toBe('bottom-right');
  });

  it('places the stack above the status bar, off the right edge', () => {
    expect(cornerRect('bottom-right', stack, viewport)).toEqual({
      left: viewport.width - TOAST_OFFSET.right - stack.width,
      top: viewport.height - TOAST_OFFSET.bottom - stack.height,
      ...stack,
    });
  });
});

describe('the browser views registry', () => {
  it('tells its listeners when a view moves or hides, not when nothing changed', () => {
    const listener = vi.fn();
    const stop = onBrowserRects(listener);
    const rect = { left: 700, top: 80, width: 700, height: 790 };
    setBrowserRect('browser-a', rect);
    setBrowserRect('browser-a', { ...rect });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(browserRects()).toEqual([rect]);
    const before = browserRects();
    setBrowserRect('browser-a', null);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(browserRects()).toEqual([]);
    expect(before).not.toBe(browserRects());
    stop();
  });
});
