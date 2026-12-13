/**
 * Where what floats goes (tooltips, menus, submenus, popovers): beside what it belongs to, kept inside the window. It
 * flips to the other side when its own has no room and slides along the edge it sits on, 8 px from the window's
 * edges. It also keeps off `avoid`, the native views over the page (the built-in browser), which would hide it.
 * Pure: the callers measure, this decides.
 */

export type Rect = { left: number; top: number; width: number; height: number };
export type Size = { width: number; height: number };
export type Side = 'top' | 'bottom' | 'left' | 'right';
export type Align = 'start' | 'center' | 'end';

/** The distance kept from the window's edges. */
export const EDGE_MARGIN = 8;

export type PlaceOptions = {
  /** The window's size, in the same pixels as the rectangles. */
  viewport: Size;
  /** The side it prefers; the opposite one is tried next, then the two others. */
  side?: Side;
  /** How it lines up with the anchor along that side. */
  align?: Align;
  /** The gap between the anchor and it. */
  offset?: number;
  margin?: number;
  /** Rectangles it should not cover (the built-in browser's views): a side that keeps clear of them wins. */
  avoid?: Rect[];
};

export type Placement = { left: number; top: number; side: Side };

const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
const ACROSS: Record<Side, [Side, Side]> = {
  top: ['right', 'left'],
  bottom: ['right', 'left'],
  left: ['bottom', 'top'],
  right: ['bottom', 'top'],
};

/** `value` held between `min` and `max`; when there is no room at all, `min` wins (its start stays on screen). */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/** Whether two rectangles overlap (touching edges do not). */
export function intersects(a: Rect, b: Rect): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

function aligned(start: number, length: number, size: number, align: Align): number {
  if (align === 'start') return start;
  if (align === 'end') return start + length - size;
  return start + length / 2 - size / 2;
}

/** Its position on one side: `fits` when that side has room for it inside the margins. */
function onSide(anchor: Rect, size: Size, side: Side, align: Align, offset: number, margin: number, viewport: Size) {
  const vertical = side === 'top' || side === 'bottom';
  let left: number;
  let top: number;
  if (vertical) {
    top = side === 'bottom' ? anchor.top + anchor.height + offset : anchor.top - offset - size.height;
    left = clamp(aligned(anchor.left, anchor.width, size.width, align), margin, viewport.width - size.width - margin);
  } else {
    left = side === 'right' ? anchor.left + anchor.width + offset : anchor.left - offset - size.width;
    top = clamp(aligned(anchor.top, anchor.height, size.height, align), margin, viewport.height - size.height - margin);
  }
  const fits = vertical
    ? top >= margin && top + size.height <= viewport.height - margin
    : left >= margin && left + size.width <= viewport.width - margin;
  return { left, top, side, fits };
}

/**
 * The position (top left corner, in the anchor's pixels) of a box of `size` beside `anchor`: on the side asked if it
 * fits, else the opposite one, else one of the other two; slid along that side to stay inside the window. Among sides
 * that fit, one clear of `avoid` wins. When no side fits, the side asked, held inside the window as far as it goes.
 */
export function place(anchor: Rect, size: Size, options: PlaceOptions): Placement {
  const { viewport, side = 'bottom', align = 'center', offset = 6, margin = EDGE_MARGIN, avoid = [] } = options;
  const order: Side[] = [side, OPPOSITE[side], ...ACROSS[side]];
  const tries = order.map((s) => onSide(anchor, size, s, align, offset, margin, viewport));
  const clear = (t: { left: number; top: number }) =>
    !avoid.some((r) => intersects({ left: t.left, top: t.top, width: size.width, height: size.height }, r));
  const best = tries.find((t) => t.fits && clear(t)) ?? tries.find((t) => t.fits);
  if (best) return { left: best.left, top: best.top, side: best.side };
  const [first] = tries;
  const fallback = first ?? onSide(anchor, size, side, align, offset, margin, viewport);
  return {
    left: clamp(fallback.left, margin, viewport.width - size.width - margin),
    top: clamp(fallback.top, margin, viewport.height - size.height - margin),
    side,
  };
}

/**
 * How far to move a box already laid out (a popover positioned by CSS under its button) so it stays inside the
 * window, `margin` from its edges: `dx`, `dy` to add to its position.
 */
export function shiftInside(box: Rect, viewport: Size, margin = EDGE_MARGIN): { dx: number; dy: number } {
  const left = clamp(box.left, margin, viewport.width - box.width - margin);
  const top = clamp(box.top, margin, viewport.height - box.height - margin);
  return { dx: left - box.left, dy: top - box.top };
}

/** A point as a rectangle of no size: what a context menu opens from. */
export const pointRect = (x: number, y: number): Rect => ({ left: x, top: y, width: 0, height: 0 });
