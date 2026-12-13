import type { FrameRect } from '../lib/design/protocol';

/** A selection or hover box inside a page the canvas scales by `zoom`: its border is 1 / zoom, one screen pixel. */
export function outline(rect: FrameRect, zoom: number) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height, border: 1 / z };
}
