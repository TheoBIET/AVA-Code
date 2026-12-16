import type { FrameRect } from '../lib/design/protocol';

/** A selection or hover box inside a page the canvas scales by `zoom`: its border is 1 / zoom, one screen pixel. */
export function outline(rect: FrameRect, zoom: number) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height, border: 1 / z };
}

export type Sides = { top: number; right: number; bottom: number; left: number };

const positive = (sides: Sides): Sides => ({
  top: Math.max(0, sides.top || 0),
  right: Math.max(0, sides.right || 0),
  bottom: Math.max(0, sides.bottom || 0),
  left: Math.max(0, sides.left || 0),
});

/**
 * The margin and padding bands of a selected element, from its border box (`rect`): each band is a box whose border
 * widths are the band's sides, as DevTools draws them. Negative margins draw no band.
 */
export function bands(rect: FrameRect, box: { margin: Sides; border: Sides; padding: Sides }) {
  const margin = positive(box.margin);
  const border = positive(box.border);
  const padding = positive(box.padding);
  return {
    margin: {
      rect: {
        x: rect.x - margin.left,
        y: rect.y - margin.top,
        width: rect.width + margin.left + margin.right,
        height: rect.height + margin.top + margin.bottom,
      },
      sides: margin,
    },
    padding: {
      rect: {
        x: rect.x + border.left,
        y: rect.y + border.top,
        width: Math.max(0, rect.width - border.left - border.right),
        height: Math.max(0, rect.height - border.top - border.bottom),
      },
      sides: padding,
    },
  };
}

/** What a selection's label says: the component and the tag, or the tag alone. */
export function labelText(facts: { tag: string; component: string | null }): string {
  return facts.component ? `${facts.component} · ${facts.tag}` : facts.tag;
}

/** Where a label `height` tall goes: above the box when there is room, else inside its top edge. */
export function labelPosition(rect: FrameRect, height: number): { left: number; top: number } {
  return { left: Math.max(0, rect.x), top: rect.y >= height ? rect.y - height : Math.max(0, rect.y) };
}
