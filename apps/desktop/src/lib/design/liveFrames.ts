// Which frames get a live iframe: a page each is costly, so only those in view (nearest the centre first) and the ones
// the user works with; the others show their thumbnail.
import { type Camera, intersects, rectToWorld, type Size } from './geometry';
import type { Frame } from './types';

export function pickLive(
  frames: Frame[],
  camera: Camera,
  viewport: Size,
  opts: { max?: number; minZoom?: number; margin?: number; keep?: string[] } = {},
): Set<string> {
  const { max = 6, minZoom = 0.1, margin = 0.25, keep = [] } = opts;
  const live = new Set(keep.filter((id) => frames.some((f) => f.id === id)));
  if (camera.zoom < minZoom) return live;
  const view = rectToWorld({ x: 0, y: 0, width: viewport.width, height: viewport.height }, camera);
  const grown = {
    x: view.x - view.width * margin,
    y: view.y - view.height * margin,
    width: view.width * (1 + 2 * margin),
    height: view.height * (1 + 2 * margin),
  };
  const centre = { x: view.x + view.width / 2, y: view.y + view.height / 2 };
  const distance = (f: Frame) => Math.hypot(f.x + f.width / 2 - centre.x, f.y + f.height / 2 - centre.y);
  const near = frames.filter((f) => !f.hidden && !live.has(f.id) && intersects(f, grown));
  near.sort((a, b) => distance(a) - distance(b));
  for (const f of near) {
    if (live.size >= max) break;
    live.add(f.id);
  }
  return live;
}
