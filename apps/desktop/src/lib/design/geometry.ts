/*
 * The canvas's geometry: a camera over an infinite world, and rectangles in it. The world layer is drawn with
 * `transform: translate(x, y) scale(zoom)` from its top left, so a world point `w` shows at `w * zoom + (x, y)` in the
 * canvas's own pixels. Pure, no DOM.
 */

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };
/** Where the world's origin sits on the canvas, in pixels, and how much the world is scaled. */
export type Camera = { x: number; y: number; zoom: number };

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 8;

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

/** A point on the canvas (its pixels, from its top left) in world coordinates. */
export function screenToWorld(p: Point, camera: Camera): Point {
  return { x: (p.x - camera.x) / camera.zoom, y: (p.y - camera.y) / camera.zoom };
}

/** A world point in the canvas's pixels. */
export function worldToScreen(p: Point, camera: Camera): Point {
  return { x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y };
}

/** A world rectangle in the canvas's pixels. */
export function rectToScreen(r: Rect, camera: Camera): Rect {
  const at = worldToScreen(r, camera);
  return { x: at.x, y: at.y, width: r.width * camera.zoom, height: r.height * camera.zoom };
}

/** A rectangle of the canvas in world coordinates. */
export function rectToWorld(r: Rect, camera: Camera): Rect {
  const at = screenToWorld(r, camera);
  return { x: at.x, y: at.y, width: r.width / camera.zoom, height: r.height / camera.zoom };
}

/** The camera zoomed by `factor` (clamped to 5–800 %) with the world point under `point` staying under it. */
export function zoomAt(camera: Camera, point: Point, factor: number): Camera {
  const zoom = clampZoom(camera.zoom * factor);
  const world = screenToWorld(point, camera);
  return { x: point.x - world.x * zoom, y: point.y - world.y * zoom, zoom };
}

/**
 * The camera that shows `bounds` (world) centred in `viewport` with `padding` pixels around it, zoomed no further
 * than `maxZoom`.
 */
export function fitCamera(bounds: Rect, viewport: Size, padding = 80, maxZoom = MAX_ZOOM): Camera {
  const roomX = Math.max(1, viewport.width - padding * 2);
  const roomY = Math.max(1, viewport.height - padding * 2);
  const fit = Math.min(roomX / Math.max(1, bounds.width), roomY / Math.max(1, bounds.height));
  const zoom = clampZoom(Math.min(fit, maxZoom));
  return {
    x: viewport.width / 2 - (bounds.x + bounds.width / 2) * zoom,
    y: viewport.height / 2 - (bounds.y + bounds.height / 2) * zoom,
    zoom,
  };
}

/** The smallest rectangle holding all of `rects`; null when there are none. */
export function unionRect(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.x);
    top = Math.min(top, r.y);
    right = Math.max(right, r.x + r.width);
    bottom = Math.max(bottom, r.y + r.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The rectangle a drag from `a` to `b` spans, whichever way it went. */
export function rectFromPoints(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

/** Whether two rectangles overlap; touching edges do not. */
export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** The ids of the rectangles `box` intersects, in their order. */
export function marqueeHits(box: Rect, rects: { id: string; rect: Rect }[]): string[] {
  return rects.filter(({ rect }) => intersects(box, rect)).map(({ id }) => id);
}

/**
 * The zoom step of a wheel event: a pinch (`ctrlKey` on macOS) sends small deltas and zooms in proportion; a ⌘-scroll
 * of a mouse wheel sends large ones, capped so a notch is one comfortable step.
 */
export function wheelZoomFactor(deltaY: number, pinch: boolean): number {
  const delta = Math.max(-100, Math.min(100, deltaY));
  return Math.exp(-delta * (pinch ? 0.01 : 0.003));
}

/**
 * Where a node dropped at `pointer` goes among `siblings` (their boxes, in order, the dragged ones left out) of a flex
 * frame: the number of siblings whose middle along the main axis lies before the pointer.
 */
export function reorderIndex(siblings: Rect[], direction: 'row' | 'column', pointer: Point): number {
  const at = direction === 'row' ? pointer.x : pointer.y;
  let index = 0;
  for (const r of siblings) {
    const middle = direction === 'row' ? r.x + r.width / 2 : r.y + r.height / 2;
    if (at > middle) index += 1;
  }
  return index;
}

/** An alignment line drawn while dragging: `axis: 'x'` is a vertical line at x = `at`, from y = `from` to `to`. */
export type Guide = { axis: 'x' | 'y'; at: number; from: number; to: number };

/** A rectangle's start, middle and end along one axis. */
const linesOf = (r: Rect, axis: 'x' | 'y') =>
  axis === 'x' ? [r.x, r.x + r.width / 2, r.x + r.width] : [r.y, r.y + r.height / 2, r.y + r.height];

/** The smallest shift along `axis` that lines one of `moving`'s edges or its middle up with another's; null if none. */
function nearestShift(moving: Rect, others: Rect[], axis: 'x' | 'y', threshold: number): number | null {
  let best: number | null = null;
  for (const other of others) {
    for (const a of linesOf(moving, axis)) {
      for (const b of linesOf(other, axis)) {
        const delta = b - a;
        if (Math.abs(delta) <= threshold && (best === null || Math.abs(delta) < Math.abs(best))) best = delta;
      }
    }
  }
  return best;
}

/** The guides of the lines `moving` shares with `others` along `axis`, one per line, spanning both rectangles. */
function guidesAlong(moving: Rect, others: Rect[], axis: 'x' | 'y'): Guide[] {
  const cross = axis === 'x' ? 'y' : 'x';
  const span = (r: Rect): [number, number] => (cross === 'y' ? [r.y, r.y + r.height] : [r.x, r.x + r.width]);
  const byLine = new Map<number, Guide>();
  for (const other of others) {
    for (const a of linesOf(moving, axis)) {
      if (!linesOf(other, axis).some((b) => Math.abs(a - b) < 0.01)) continue;
      const [m0, m1] = span(moving);
      const [o0, o1] = span(other);
      const seen = byLine.get(a);
      byLine.set(a, {
        axis,
        at: a,
        from: Math.min(m0, o0, seen?.from ?? Infinity),
        to: Math.max(m1, o1, seen?.to ?? -Infinity),
      });
    }
  }
  return [...byLine.values()];
}

/**
 * Smart guides: the shift that lines `moving` up with the nearest edge or middle of `others` within `threshold`
 * (world units), on each axis, and the guides to draw once shifted.
 */
export function snap(moving: Rect, others: Rect[], threshold: number): { dx: number; dy: number; guides: Guide[] } {
  const sx = nearestShift(moving, others, 'x', threshold);
  const sy = nearestShift(moving, others, 'y', threshold);
  const dx = sx ?? 0;
  const dy = sy ?? 0;
  const moved = { ...moving, x: moving.x + dx, y: moving.y + dy };
  const guides = [
    ...(sx === null ? [] : guidesAlong(moved, others, 'x')),
    ...(sy === null ? [] : guidesAlong(moved, others, 'y')),
  ];
  return { dx, dy, guides };
}

/** A gap to label while dragging: along `axis` from `from` to `to`, drawn across at `at`. */
export type Distance = { axis: 'x' | 'y'; from: number; to: number; at: number };

/**
 * The gaps from `moving` to the nearest rectangle on each side among `others` that faces it (overlaps it across),
 * or to the inside edge of `container` when no rectangle does.
 */
export function distances(moving: Rect, others: Rect[], container: Rect | null): Distance[] {
  const out: Distance[] = [];
  const right = moving.x + moving.width;
  const bottom = moving.y + moving.height;
  const overlap = (a0: number, a1: number, b0: number, b1: number) => {
    const lo = Math.max(a0, b0);
    const hi = Math.min(a1, b1);
    return hi > lo ? (lo + hi) / 2 : null;
  };
  const side = (axis: 'x' | 'y', before: boolean) => {
    let best: Distance | null = null;
    for (const o of others) {
      const at =
        axis === 'x' ? overlap(moving.y, bottom, o.y, o.y + o.height) : overlap(moving.x, right, o.x, o.x + o.width);
      if (at === null) continue;
      const oEnd = axis === 'x' ? o.x + o.width : o.y + o.height;
      const oStart = axis === 'x' ? o.x : o.y;
      const start = axis === 'x' ? moving.x : moving.y;
      const end = axis === 'x' ? right : bottom;
      const edge = before ? start : end;
      const gap = before ? edge - oEnd : oStart - edge;
      if (gap < 0) continue;
      if (!best || gap < Math.abs(best.to - best.from))
        best = before ? { axis, from: oEnd, to: edge, at } : { axis, from: edge, to: oStart, at };
    }
    if (!best && container) {
      const at = axis === 'x' ? moving.y + moving.height / 2 : moving.x + moving.width / 2;
      if (axis === 'x' && before && moving.x >= container.x) best = { axis, from: container.x, to: moving.x, at };
      if (axis === 'x' && !before && right <= container.x + container.width)
        best = { axis, from: right, to: container.x + container.width, at };
      if (axis === 'y' && before && moving.y >= container.y) best = { axis, from: container.y, to: moving.y, at };
      if (axis === 'y' && !before && bottom <= container.y + container.height)
        best = { axis, from: bottom, to: container.y + container.height, at };
    }
    if (best) out.push(best);
  };
  side('x', true);
  side('x', false);
  side('y', true);
  side('y', false);
  return out;
}

/** A resize handle, as fractions of the box: `{ x: 1, y: 1 }` is the bottom right corner, `{ x: 0.5, y: 0 }` the top. */
export type Handle = { x: 0 | 0.5 | 1; y: 0 | 0.5 | 1 };

/**
 * `rect` resized by dragging `handle` to `pointer`: the opposite edges stay put, dragging past them flips the box.
 * `keepRatio` (Shift) keeps the width-to-height ratio, from whichever axis's scale moved further from 1; an edge
 * handle scales the other axis around the middle.
 */
export function resizeRect(rect: Rect, handle: Handle, pointer: Point, keepRatio: boolean): Rect {
  let x0 = rect.x;
  let x1 = rect.x + rect.width;
  let y0 = rect.y;
  let y1 = rect.y + rect.height;
  if (handle.x === 0) x0 = pointer.x;
  else if (handle.x === 1) x1 = pointer.x;
  if (handle.y === 0) y0 = pointer.y;
  else if (handle.y === 1) y1 = pointer.y;
  if (keepRatio && rect.width > 0 && rect.height > 0) {
    const sx = (x1 - x0) / rect.width;
    const sy = (y1 - y0) / rect.height;
    const sign = (s: number) => (s < 0 ? -1 : 1);
    let scale: number;
    if (handle.x === 0.5) scale = Math.abs(sy);
    else if (handle.y === 0.5) scale = Math.abs(sx);
    else scale = Math.abs(Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy);
    const width = rect.width * scale;
    const height = rect.height * scale;
    if (handle.x === 0) x0 = x1 - width * sign(sx);
    else if (handle.x === 1) x1 = x0 + width * sign(sx);
    else {
      const middle = rect.x + rect.width / 2;
      x0 = middle - width / 2;
      x1 = middle + width / 2;
    }
    if (handle.y === 0) y0 = y1 - height * sign(sy);
    else if (handle.y === 1) y1 = y0 + height * sign(sy);
    else {
      const middle = rect.y + rect.height / 2;
      y0 = middle - height / 2;
      y1 = middle + height / 2;
    }
  }
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
}

export type AlignEdge = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

/** Where each rectangle goes to line up its `edge` with the same edge of all of them together. */
export function align(rects: { id: string; rect: Rect }[], edge: AlignEdge): Record<string, Point> {
  const bounds = unionRect(rects.map((r) => r.rect));
  const out: Record<string, Point> = {};
  if (!bounds) return out;
  for (const { id, rect } of rects) {
    let { x, y } = rect;
    if (edge === 'left') x = bounds.x;
    else if (edge === 'hcenter') x = bounds.x + (bounds.width - rect.width) / 2;
    else if (edge === 'right') x = bounds.x + bounds.width - rect.width;
    else if (edge === 'top') y = bounds.y;
    else if (edge === 'vcenter') y = bounds.y + (bounds.height - rect.height) / 2;
    else y = bounds.y + bounds.height - rect.height;
    out[id] = { x, y };
  }
  return out;
}

/** Where each rectangle goes for equal gaps between them along `axis`; the first and the last stay. */
export function distribute(rects: { id: string; rect: Rect }[], axis: 'x' | 'y'): Record<string, Point> {
  const out: Record<string, Point> = {};
  for (const { id, rect } of rects) out[id] = { x: rect.x, y: rect.y };
  if (rects.length < 3) return out;
  const size = (r: Rect) => (axis === 'x' ? r.width : r.height);
  const sorted = [...rects].sort((a, b) => a.rect[axis] - b.rect[axis]);
  const start = Math.min(...sorted.map((r) => r.rect[axis]));
  const end = Math.max(...sorted.map((r) => r.rect[axis] + size(r.rect)));
  const gap = (end - start - sorted.reduce((sum, r) => sum + size(r.rect), 0)) / (sorted.length - 1);
  let at = start;
  for (const { id, rect } of sorted) {
    out[id] = axis === 'x' ? { x: at, y: rect.y } : { x: rect.x, y: at };
    at += size(rect) + gap;
  }
  return out;
}
