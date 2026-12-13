import { type Camera, type Point, type Rect, rectToScreen, type Size } from '@/lib/design/geometry';
import type { Frame, Section } from '@/lib/design/types';

/** How wide a text is in a font ("500 11px Geist"), in pixels. */
export type Measure = (text: string, font: string) => number;

let context: CanvasRenderingContext2D | null = null;
const widths = new Map<string, number>();

/** Measures with a 2D canvas, once per text and font. Outside a DOM, a rough guess. */
export const measureText: Measure = (text, font) => {
  const key = `${font}\n${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  context ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  let width = text.length * 6.5;
  if (context) {
    context.font = font;
    width = context.measureText(text).width;
  }
  if (widths.size > 2000) widths.clear();
  widths.set(key, width);
  return width;
};

/** The UI's font family as the page sets it (the user's font settings win over Geist). */
export function uiFont(): string {
  return typeof document === 'undefined' ? 'sans-serif' : getComputedStyle(document.body).fontFamily;
}

/** Below this width on screen a frame has no title row (Figma's way with tiny frames): its layer still names it. */
export const TITLE_MIN = 56;

/** What a frame's title row has room for: its name first, then the badge, then the size. */
export function titleFit(
  width: number,
  text: { name: number; badge: number; size: number },
  picked: boolean,
): { name: boolean; badge: boolean; size: boolean } {
  if (width < TITLE_MIN) return { name: false, badge: false, size: false };
  // The dot and its gap, the name, the star.
  const base = 12 + text.name + (picked ? 18 : 0);
  // A gap, then the chip's padding.
  const badge = base + 6 + 8 + text.badge <= width;
  // A gap and the size's own left padding.
  const size = base + (badge ? 6 + 8 + text.badge : 0) + 6 + 8 + text.size <= width;
  return { name: true, badge, size };
}

/** A section's name, a frame's title row: their heights on screen and how far above their box they sit. */
const LABEL = { height: 16, above: 20, gap: 2 };
const TITLE = { height: 16, above: 22 };

/**
 * Where each section's name goes on screen, and which frames' title rows give way. A name sits 20 px above its section,
 * and above its frames' title rows when they rise past it; it never climbs into the section above it (zoomed out, the
 * gap between two sections gets thin), and a frame's title row that would run into that section or into the name is
 * not drawn: the name says where you are, the frame keeps its tooltip and its layer.
 */
export function sectionChrome(
  sections: Section[],
  frames: Frame[],
  camera: Camera,
  labelWidth: (section: Section) => number,
): { labels: Map<string, number>; hidden: Set<string> } {
  const labels = new Map<string, number>();
  const hidden = new Set<string>();
  const boxes = sections.map((s) => ({ section: s, r: rectToScreen(s, camera) }));
  // The lowest edge of a section above `r` and across [left, right], plus a gap; -Infinity when none.
  const floorOf = (r: Rect, left: number, right: number) => {
    let floor = -Infinity;
    for (const o of boxes) {
      const bottom = o.r.y + o.r.height;
      if (bottom > r.y + 0.5 || o.r.x >= right || o.r.x + o.r.width <= left) continue;
      floor = Math.max(floor, bottom + LABEL.gap);
    }
    return floor;
  };
  for (const { section, r } of boxes) {
    const own = frames.filter((f) => f.section === section.id).map((f) => ({ f, s: rectToScreen(f, camera) }));
    // Frames whose title row would cross into the section above.
    const shown = own.filter(({ f, s }) => {
      const ok = s.y - TITLE.above >= floorOf(r, s.x, s.x + s.width);
      if (!ok) hidden.add(f.id);
      return ok;
    });
    const natural = Math.min(r.y - LABEL.above, ...shown.map(({ s }) => s.y - TITLE.above - LABEL.height - LABEL.gap));
    const left = r.x + 2;
    const right = left + Math.min(labelWidth(section), Math.max(r.width, 40));
    const top = Math.max(natural, floorOf(r, left, right));
    labels.set(section.id, top);
    // Title rows the name now sits on.
    for (const { f, s } of shown) {
      const rowTop = s.y - TITLE.above;
      const crosses = rowTop < top + LABEL.height && rowTop + TITLE.height > top;
      if (crosses && s.x < right && s.x + s.width > left) hidden.add(f.id);
    }
  }
  return { labels, hidden };
}

/** Where a card opens beside a pin (an element's top right corner), in the canvas's pixels. */
export const CARD_MARGIN = 8;
const PIN_HEIGHT = 22;

/**
 * A card beside a pin, kept off the element it is about: to the pin's right, else left of the whole element, else
 * under it, else above its pin; when none has room, left of the pin as before. Always inside the canvas.
 */
export function placeCard(at: Point, card: Size, viewport: Size, element: Size | null): Point {
  const m = CARD_MARGIN;
  const clampTop = (top: number) => Math.max(m, Math.min(top, viewport.height - card.height - m));
  const clampLeft = (left: number) => Math.max(m, Math.min(left, viewport.width - card.width - m));
  // Clear of the pin, which stands on the point's top right.
  const right = at.x + PIN_HEIGHT + 6;
  if (right + card.width + m <= viewport.width) return { x: right, y: clampTop(at.y - 12) };
  const el = element ?? { width: 0, height: 0 };
  const beside = at.x - el.width - 16 - card.width;
  if (beside >= m) return { x: beside, y: clampTop(at.y - 12) };
  if (element) {
    const below = at.y + el.height + 12;
    if (below + card.height + m <= viewport.height) return { x: clampLeft(at.x - el.width), y: below };
    const above = at.y - PIN_HEIGHT - 8 - card.height;
    if (above >= m) return { x: clampLeft(at.x - el.width), y: above };
  }
  return { x: Math.max(m, at.x - 16 - card.width), y: clampTop(at.y - 12) };
}
