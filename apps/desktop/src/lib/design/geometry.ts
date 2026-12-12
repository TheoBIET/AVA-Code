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
