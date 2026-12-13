// Where a comment's pin sits on the canvas: at the top right of the element it points at, inside its frame.
import type { Point } from './geometry';
import type { FrameRect } from './protocol';
import type { Anchor, Frame } from './types';

/**
 * The world point of the pin: from the element's `live` rect (the frame agent's, relative to the frame's viewport) when
 * known, else from its stored document rect minus the frame's `scroll`. Null when the element is outside the frame's
 * viewport; a partly visible one keeps its pin at the viewport's edge.
 */
export function pinPoint(
  frame: Frame,
  anchor: Anchor,
  live: FrameRect | null,
  scroll: { x: number; y: number },
): Point | null {
  const r = live ?? {
    x: anchor.rect.x - scroll.x,
    y: anchor.rect.y - scroll.y,
    width: anchor.rect.width,
    height: anchor.rect.height,
  };
  const visible = r.x < frame.width && r.x + r.width > 0 && r.y < frame.height && r.y + r.height > 0;
  if (!visible) return null;
  const x = Math.min(frame.width, Math.max(0, r.x + r.width));
  const y = Math.min(frame.height, Math.max(0, r.y));
  return { x: frame.x + x, y: frame.y + y };
}
