/**
 * The built-in browser's tabs are native views laid over AVA's page (`BrowserPane`), drawn above it: anything AVA
 * draws in their place (a menu, a dialog, the palette, a toast) would show behind them. So:
 *
 * - the panes say where their views show (`setBrowserRect`), for what floats to keep off them: tooltips and menus
 *   place themselves elsewhere (`lib/placement.ts`), toasts go to a free corner (`toastCorner`);
 * - what must still go over a view is found in the page by its role (`COVERS`, or `data-covers-browser` on anything
 *   else that floats); a pane whose view it overlaps hides the view meanwhile and shows a still picture of the page
 *   in its place (`coverRects`, `watchCovers`).
 *
 * Rectangles are in the page's CSS pixels (`getBoundingClientRect`).
 */

import { type Rect, type Size, intersects } from './placement';

/**
 * What floats over the page and must stay visible: dialogs, menus, lists that drop down (the editor's completions
 * among them), toasts. Not tooltips: they place themselves off the views (`lib/placement.ts`), and when no side is
 * free they overlap the page rather than hide it.
 */
export const COVERS = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-sonner-toast]',
  '[data-covers-browser]',
].join(', ');

/** Whether a view's rectangle is overlapped by any of `covers`. */
export function covered(view: Rect, covers: Rect[]): boolean {
  return covers.some((cover) => intersects(view, cover));
}

type Box = { left: number; top: number; width: number; height: number };
type Floating = { box: Box; fixedParent: Box | null };

/**
 * What covers, from the elements found: each one's box, grown to its parent's when the parent is a fixed layer (a
 * dialog's backdrop dims the whole window, so a view must not show through it). Empty boxes cover nothing.
 */
export function coverBoxes(found: Floating[]): Rect[] {
  return found.flatMap(({ box, fixedParent }) => {
    const rect = fixedParent && fixedParent.width > 0 && fixedParent.height > 0 ? union(box, fixedParent) : box;
    return rect.width > 0 && rect.height > 0 ? [rect] : [];
  });
}

function union(a: Box, b: Box): Rect {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  const right = Math.max(a.left + a.width, b.left + b.width);
  const bottom = Math.max(a.top + a.height, b.top + b.height);
  return { left, top, width: right - left, height: bottom - top };
}

const box = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/** The rectangles of what floats over the page now; not what holds `within` (a dialog the browser itself is in). */
export function coverRects(within?: Element | null): Rect[] {
  const elements = [...document.querySelectorAll(COVERS)].filter((el) => !within || !el.contains(within));
  const found = elements.map((el) => {
    const parent = el.parentElement;
    const fixed = parent && parent !== document.body && getComputedStyle(parent).position === 'fixed';
    return { box: box(el), fixedParent: fixed ? box(parent) : null };
  });
  return coverBoxes(found);
}

// What floats changing: one observer for every pane, its news gathered once a frame.
const coverListeners = new Set<() => void>();
let observer: MutationObserver | null = null;
let frame = 0;

/**
 * Calls `listener` (once a frame at most) when something that floats may have come or gone: the page's elements
 * added, removed, or given a role. Stops observing when the last listener goes.
 */
export function watchCovers(listener: () => void): () => void {
  coverListeners.add(listener);
  if (!observer) {
    observer = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        for (const l of coverListeners) l();
      });
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      // Not `style`: what moves is followed by the panes' own tick; what comes and goes is a child added or removed.
      attributeFilter: ['role', 'data-covers-browser'],
    });
  }
  return () => {
    coverListeners.delete(listener);
    if (coverListeners.size > 0 || !observer) return;
    observer.disconnect();
    observer = null;
    cancelAnimationFrame(frame);
    frame = 0;
  };
}

// Where the browser's views show now, each pane's.
const views = new Map<string, Rect>();
const viewListeners = new Set<() => void>();
let viewList: Rect[] = [];

/** A pane's view showing at `rect`, or hidden (null). */
export function setBrowserRect(label: string, rect: Rect | null) {
  const before = views.get(label);
  if (rect === null ? before === undefined : before !== undefined && sameRect(before, rect)) return;
  if (rect === null) views.delete(label);
  else views.set(label, rect);
  viewList = [...views.values()];
  for (const l of viewListeners) l();
}

const sameRect = (a: Rect, b: Rect) =>
  Math.round(a.left) === Math.round(b.left) &&
  Math.round(a.top) === Math.round(b.top) &&
  Math.round(a.width) === Math.round(b.width) &&
  Math.round(a.height) === Math.round(b.height);

/** The browser's views showing now: what floats keeps off them. */
export const browserRects = (): Rect[] => viewList;

/** For `useSyncExternalStore`. */
export function onBrowserRects(listener: () => void): () => void {
  viewListeners.add(listener);
  return () => viewListeners.delete(listener);
}

export type Corner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

/** The toasts' room from the window's edges, as the `Toaster` sets it: above the status bar, below the title bar. */
export const TOAST_OFFSET = { top: 52, right: 16, bottom: 40, left: 16 };

/** The corner the toasts' stack goes to, in that order of preference. */
const CORNERS: Corner[] = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];

/** The rectangle a stack of `size` takes in a corner of the window. */
export function cornerRect(corner: Corner, size: Size, viewport: Size, offset = TOAST_OFFSET): Rect {
  const left = corner.endsWith('right') ? viewport.width - offset.right - size.width : offset.left;
  const top = corner.startsWith('bottom') ? viewport.height - offset.bottom - size.height : offset.top;
  return { left, top, width: size.width, height: size.height };
}

/**
 * Where toasts go so no browser view hides them: bottom right as usual, else the first corner clear of every view.
 * When none is clear, bottom right all the same: the view under them then steps aside while they show.
 */
export function toastCorner(stack: Size, viewport: Size, views: Rect[]): Corner {
  return CORNERS.find((c) => !covered(cornerRect(c, stack, viewport), views)) ?? 'bottom-right';
}
