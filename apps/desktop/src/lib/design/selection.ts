/*
 * The canvas's selection and what the move tool does to it: marquee, move (twins with their main, a section with its
 * frames and images, joining or leaving a section where it is dropped), snapping, resize, align and distribute,
 * delete and copy. Each gesture is one batch of `Change`s, one undo step. Pure, no DOM.
 */
import {
  type AlignEdge,
  align,
  type Distance,
  distribute,
  type Guide,
  type Handle,
  intersects,
  marqueeHits,
  type Point,
  type Rect,
  snap,
  unionRect,
} from './geometry';
import { cloneItems, groupOf, withTwins } from './twins';
import type { Change, Frame, ImageRef, Page, Section } from './types';

/** What is selected on a page: frames, sections and images by id; none is an empty list. */
export type Selection = { page: string; ids: string[] };

export type ItemKind = 'frame' | 'section' | 'image';
type Item = { kind: ItemKind; id: string; item: Frame | Section | ImageRef };

/** How close, in screen pixels, an edge or a middle must come to another's to snap to it. */
export const SNAP_PX = 6;
/** A frame's viewport, as Rust accepts it. */
export const FRAME_MIN = 200;
export const FRAME_MAX = 4096;
/** Sections and images. */
const ITEM_MAX = 20000;
/** The space a duplicate keeps from what is beside it. */
export const DUPLICATE_GAP = 80;

const rectOf = (r: Rect): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });
const centre = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const inside = (p: Point, r: Rect) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/** The item `id` of the page, whatever its kind. */
export function itemOf(page: Page, id: string): Item | null {
  const section = page.sections.find((s) => s.id === id);
  if (section) return { kind: 'section', id, item: section };
  const frame = page.frames.find((f) => f.id === id);
  if (frame) return { kind: 'frame', id, item: frame };
  const image = page.images.find((i) => i.id === id);
  if (image) return { kind: 'image', id, item: image };
  return null;
}

type Flagged = { hidden?: boolean; locked?: boolean; section?: string; twinOf?: string };

/** The section an item sits in, when it is on the page. */
const sectionOf = (page: Page, item: Flagged) =>
  item.section === undefined ? undefined : page.sections.find((s) => s.id === item.section);

/** A twin's main frame on the page: its eye and lock are the whole group's. */
const mainOf = (page: Page, item: Flagged) =>
  item.twinOf === undefined ? undefined : page.frames.find((f) => f.id === item.twinOf);

/**
 * Whether an item is out of sight: hidden itself, in a hidden section, or the twin of a hidden main (twins go with
 * their main). Hidden items are not drawn.
 */
export function isHidden(page: Page, item: Flagged): boolean {
  const main = mainOf(page, item);
  return (
    item.hidden === true ||
    sectionOf(page, item)?.hidden === true ||
    (main !== undefined && (main.hidden === true || sectionOf(page, main)?.hidden === true))
  );
}

/**
 * Whether an item is locked: itself, or its section. Locked items are not selected nor moved on the canvas, but they
 * are still drawn and snapped to (they are part of the layout).
 */
export function isLocked(page: Page, item: Flagged): boolean {
  const main = mainOf(page, item);
  return (
    item.locked === true ||
    sectionOf(page, item)?.locked === true ||
    (main !== undefined && (main.locked === true || sectionOf(page, main)?.locked === true))
  );
}

/** Whether the item `id` is locked (itself, its section or its main). */
function lockedId(page: Page, id: string): boolean {
  const found = itemOf(page, id);
  return found !== null && isLocked(page, found.item);
}

/** Whether a click or a marquee may take an item: shown and not locked. */
export function isSelectable(page: Page, item: Flagged): boolean {
  return !isHidden(page, item) && !isLocked(page, item);
}

/**
 * A marquee: the frames and images it touches, and the sections it holds whole (a section brings its frames and
 * images, so they are not taken on their own). Hidden and locked items are left out.
 */
export function marqueeSelect(page: Page, box: Rect): string[] {
  const selectable = (i: Flagged) => isSelectable(page, i);
  const sections = page.sections.filter((s) => selectable(s) && contains(box, s)).map((s) => s.id);
  const taken = new Set(sections);
  const loose = [...page.frames, ...page.images].filter(
    (i) => selectable(i) && !(i.section !== undefined && taken.has(i.section)),
  );
  return [
    ...sections,
    ...marqueeHits(
      box,
      loose.map((i) => ({ id: i.id, rect: i })),
    ),
  ];
}

/** Shift-click: `id` out of the selection if it is in, else added. */
export function toggleId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id];
}

/** ⌘A: the page's sections, and the frames and images outside them. */
export function selectAllIds(page: Page): string[] {
  const selectable = (i: Flagged) => isSelectable(page, i);
  const sections = page.sections.filter(selectable);
  const shown = new Set(sections.map((s) => s.id));
  const loose = [...page.frames, ...page.images].filter(
    (i) => selectable(i) && !(i.section !== undefined && shown.has(i.section)),
  );
  return [...sections.map((s) => s.id), ...loose.map((i) => i.id)];
}

/** The ids still on the page, each once. */
export function pruneIds(page: Page, ids: string[]): string[] {
  return [...new Set(ids)].filter((id) => itemOf(page, id) !== null);
}

/** The box around the selected items (their twins aside); null when nothing is. */
export function selectionBounds(page: Page, ids: string[]): Rect | null {
  return unionRect(ids.flatMap((id) => itemOf(page, id)?.item ?? []).map(rectOf));
}

/** The words for a batch's label: the item's name, or "2 frames", "3 sections", "4 items". */
export function itemsLabel(page: Page, ids: string[]): string {
  const items = ids.flatMap((id) => itemOf(page, id) ?? []);
  const [first] = items;
  if (!first) return 'nothing';
  if (items.length === 1) return first.item.name;
  const kind = items.every((i) => i.kind === first.kind) ? first.kind : 'item';
  return `${items.length} ${kind}s`;
}

/** What goes along with `ids`: frames' twins, and sections' frames and images (with their twins), each once. */
export function movingIds(page: Page, ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    out.push(id);
    if (page.sections.some((s) => s.id === id)) {
      for (const i of [...page.frames, ...page.images]) if (i.section === id) out.push(i.id);
    }
  }
  return withTwins(page, out);
}

/** The top-most visible section under a point, among sections at the given places. */
function sectionUnder(sections: Section[], at: Point): Section | null {
  for (let i = sections.length - 1; i >= 0; i--) {
    const s = sections[i];
    if (s && !s.hidden && inside(at, s)) return s;
  }
  return null;
}

/**
 * The batch that moves each of `moves`' items by its offset, with what goes along (`movingIds`). A frame or an image
 * that does not move with its section joins the section its middle lands in, or leaves it for none; a picked frame
 * that leaves its section is unpicked first (Rust refuses a pick outside its section). Without `rehome` (align and
 * distribute), sections stay as they are. Positions are whole pixels.
 */
export function moveChanges(
  page: Page,
  picks: Record<string, string>,
  moves: Record<string, Point>,
  { rehome = true }: { rehome?: boolean } = {},
): Change[] {
  const delta = new Map<string, Point>();
  // A locked item is not moved (what a moving section carries goes along, as in Figma).
  for (const [id, by] of Object.entries(moves).filter(([id]) => !lockedId(page, id))) {
    for (const moved of movingIds(page, [id])) if (!delta.has(moved)) delta.set(moved, by);
  }
  const at = <T extends Rect & { id: string }>(item: T): T => {
    const by = delta.get(item.id);
    return by ? { ...item, x: Math.round(item.x + by.x), y: Math.round(item.y + by.y) } : item;
  };
  const sections = page.sections.map(at);
  const movedSections = new Set(page.sections.filter((s) => delta.has(s.id)).map((s) => s.id));

  const unpick: Change[] = [];
  const changes: Change[] = [];
  /** The section patch of an item dropped at `rect`, if it changes. */
  const settle = (id: string, current: string | undefined, rect: Rect): { section?: string | null } => {
    if (!rehome || (current !== undefined && movedSections.has(current))) return {};
    const target = sectionUnder(sections, centre(rect))?.id;
    if (target === current) return {};
    if (current !== undefined && picks[current] === id) unpick.push({ op: 'setPick', section: current, frame: null });
    return { section: target ?? null };
  };
  for (const s of page.sections) {
    if (!delta.has(s.id)) continue;
    const moved = at(s);
    changes.push({ op: 'updateSection', id: s.id, set: { x: moved.x, y: moved.y } });
  }
  for (const f of page.frames) {
    const by = delta.get(f.id);
    if (!by) continue;
    const moved = at(f);
    changes.push({ op: 'updateFrame', id: f.id, set: { x: moved.x, y: moved.y, ...settle(f.id, f.section, moved) } });
  }
  for (const i of page.images) {
    const by = delta.get(i.id);
    if (!by) continue;
    const moved = at(i);
    changes.push({ op: 'updateImage', id: i.id, set: { x: moved.x, y: moved.y, ...settle(i.id, i.section, moved) } });
  }
  return [...unpick, ...changes];
}

/** The units align and distribute move: a frame's twin group as one box, any other item as itself. */
function unitsOf(page: Page, ids: string[]): { id: string; rect: Rect }[] {
  const seen = new Set<string>();
  const out: { id: string; rect: Rect }[] = [];
  for (const id of ids) {
    const group = groupOf(page, id);
    const key = group[0] ?? id;
    if (seen.has(key)) continue;
    seen.add(key);
    const rect = unionRect(group.flatMap((g) => itemOf(page, g)?.item ?? []).map(rectOf));
    if (rect) out.push({ id: key, rect });
  }
  return out;
}

function movesTo(units: { id: string; rect: Rect }[], to: Record<string, Point>): Record<string, Point> {
  const moves: Record<string, Point> = {};
  for (const { id, rect } of units) {
    const p = to[id];
    if (!p) continue;
    const at = { x: Math.round(p.x), y: Math.round(p.y) };
    if (at.x !== rect.x || at.y !== rect.y) moves[id] = { x: at.x - rect.x, y: at.y - rect.y };
  }
  return moves;
}

/** Lines up the selection's edges (a frame's twins move with it, as one box); nothing for fewer than two. */
export function alignChanges(page: Page, picks: Record<string, string>, ids: string[], edge: AlignEdge): Change[] {
  const units = unitsOf(page, ids);
  if (units.length < 2) return [];
  return moveChanges(page, picks, movesTo(units, align(units, edge)), { rehome: false });
}

/** Equal gaps between the selection's items along `axis`; nothing for fewer than three. */
export function distributeChanges(page: Page, picks: Record<string, string>, ids: string[], axis: 'x' | 'y'): Change[] {
  const units = unitsOf(page, ids);
  if (units.length < 3) return [];
  return moveChanges(page, picks, movesTo(units, distribute(units, axis)), { rehome: false });
}

/** What a drag snaps to: the visible items that do not move. */
export function snapTargets(page: Page, moving: Set<string>): Rect[] {
  return [...page.sections, ...page.frames, ...page.images]
    .filter((i) => !isHidden(page, i) && !moving.has(i.id))
    .map(rectOf);
}

/** A dragged box snapped to the lines of `targets` within `SNAP_PX` on screen, and the guides to draw. */
export function snapMove(rect: Rect, targets: Rect[], zoom: number): { dx: number; dy: number; guides: Guide[] } {
  return snap(rect, targets, SNAP_PX / zoom);
}

/** The nearest of `targets`' lines along `axis` within `threshold` of `value`, else `value`. */
function snapValue(value: number, targets: Rect[], axis: 'x' | 'y', threshold: number): number {
  let best = value;
  let gap = threshold;
  for (const r of targets) {
    const lines = axis === 'x' ? [r.x, r.x + r.width / 2, r.x + r.width] : [r.y, r.y + r.height / 2, r.y + r.height];
    for (const line of lines) {
      const d = Math.abs(line - value);
      if (d <= gap) {
        gap = d;
        best = line;
      }
    }
  }
  return best;
}

/** A resize handle's pointer snapped, on the axes the handle moves, to the lines of `targets` nearby. */
export function snapResizePoint(pointer: Point, handle: Handle, targets: Rect[], zoom: number): Point {
  const threshold = SNAP_PX / zoom;
  return {
    x: handle.x === 0.5 ? pointer.x : snapValue(pointer.x, targets, 'x', threshold),
    y: handle.y === 0.5 ? pointer.y : snapValue(pointer.y, targets, 'y', threshold),
  };
}

/** The guides of the lines `rect` already shares with `targets` (a resized box, once snapped). */
export function guidesFor(rect: Rect, targets: Rect[]): Guide[] {
  return snap(rect, targets, 0.01).guides;
}

/**
 * What a dragged box measures its gaps against: the section its middle is in (not one that moves) and that section's
 * other frames and images; outside any, the page's other top-level items.
 */
export function measureTargets(
  page: Page,
  moving: Set<string>,
  rect: Rect,
): { container: Rect | null; others: Rect[] } {
  const section = sectionUnder(
    page.sections.filter((s) => !moving.has(s.id)),
    centre(rect),
  );
  const shown = [...page.frames, ...page.images].filter((i) => !isHidden(page, i) && !moving.has(i.id));
  if (section) return { container: section, others: shown.filter((i) => i.section === section.id).map(rectOf) };
  const loose = shown.filter((i) => i.section === undefined || !page.sections.some((s) => s.id === i.section));
  const sections = page.sections.filter((s) => !s.hidden && !moving.has(s.id));
  return { container: null, others: [...sections, ...loose].map(rectOf) };
}

export type { Distance, Guide };

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** `size` along one axis clamped, keeping the edge across from the handle (or the middle, for a side handle). */
function clampAxis(start: number, size: number, side: 0 | 0.5 | 1, min: number, max: number): [number, number] {
  const next = clamp(size, min, max);
  if (side === 0) return [start + size - next, next];
  if (side === 0.5) return [start + (size - next) / 2, next];
  return [start, next];
}

/**
 * A resize handle's pointer kept on its side of the opposite edge (at least `min` away), so the box stops at its
 * smallest instead of flipping over.
 */
export function keepUnflipped(from: Rect, handle: Handle, pointer: Point, min = 1): Point {
  let { x, y } = pointer;
  if (handle.x === 1) x = Math.max(x, from.x + min);
  else if (handle.x === 0) x = Math.min(x, from.x + from.width - min);
  if (handle.y === 1) y = Math.max(y, from.y + min);
  else if (handle.y === 0) y = Math.min(y, from.y + from.height - min);
  return { x, y };
}

/** The space a main keeps from its twin when it grows over it (the default pair's). */
const TWIN_GAP = 80;

/**
 * Each selected item's box once the selection's box `from` is resized to `to` by `handle`: scaled with it, a frame's
 * viewport kept within 200..4096 (sections and images within 1..20000). Twins keep their own viewport; one the main
 * now overlaps moves to its right.
 */
export function resizePreview(page: Page, ids: string[], from: Rect, to: Rect, handle: Handle): Record<string, Rect> {
  const sx = from.width > 0 ? to.width / from.width : 1;
  const sy = from.height > 0 ? to.height / from.height : 1;
  const out: Record<string, Rect> = {};
  for (const id of ids) {
    const found = itemOf(page, id);
    if (!found) continue;
    const r = found.item;
    const scaled = {
      x: to.x + (r.x - from.x) * sx,
      y: to.y + (r.y - from.y) * sy,
      width: r.width * sx,
      height: r.height * sy,
    };
    const [min, max] = found.kind === 'frame' ? [FRAME_MIN, FRAME_MAX] : [1, ITEM_MAX];
    const [x, width] = clampAxis(scaled.x, scaled.width, handle.x, min, max);
    const [y, height] = clampAxis(scaled.y, scaled.height, handle.y, min, max);
    out[id] = { x, y, width, height };
  }
  for (const f of page.frames) {
    const main = f.twinOf === undefined ? undefined : out[f.twinOf];
    if (!main || out[f.id] || !intersects(main, f)) continue;
    out[f.id] = { x: main.x + main.width + TWIN_GAP, y: f.y, width: f.width, height: f.height };
  }
  return out;
}

/** The batch that keeps a resize's boxes, in whole pixels. */
export function resizeChanges(page: Page, boxes: Record<string, Rect>): Change[] {
  const changes: Change[] = [];
  for (const [id, r] of Object.entries(boxes)) {
    const found = itemOf(page, id);
    if (!found) continue;
    const set = {
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.max(1, Math.round(r.width)),
      height: Math.max(1, Math.round(r.height)),
    };
    if (found.kind === 'section') changes.push({ op: 'updateSection', id, set });
    else if (found.kind === 'frame') changes.push({ op: 'updateFrame', id, set });
    else changes.push({ op: 'updateImage', id, set });
  }
  return changes;
}

/**
 * The batch that deletes `ids` with what goes along: a frame's twins (removing a main removes them), a section's frames
 * and images. Rust drops their picks, comments and proofs.
 */
export function deleteChanges(page: Page, ids: string[]): Change[] {
  const gone = new Set(
    movingIds(
      page,
      ids.filter((id) => !lockedId(page, id)),
    ),
  );
  return [
    ...page.frames
      .filter((f) => gone.has(f.id) && (f.twinOf === undefined || !gone.has(f.twinOf)))
      .map((f): Change => ({ op: 'removeFrame', id: f.id })),
    ...page.images.filter((i) => gone.has(i.id)).map((i): Change => ({ op: 'removeImage', id: i.id })),
    ...page.sections.filter((s) => gone.has(s.id)).map((s): Change => ({ op: 'removeSection', id: s.id })),
  ];
}

/**
 * Where ⌘D puts a copy: to the right of the selection (twins and a section's content included), past the frames and
 * images already there.
 */
export function duplicateOffset(page: Page, ids: string[]): Point {
  const moving = new Set(movingIds(page, ids));
  const bounds = unionRect([...page.sections, ...page.frames, ...page.images].filter((i) => moving.has(i.id)));
  if (!bounds) return { x: 0, y: 0 };
  const obstacles = [...page.frames, ...page.images].filter((i) => !isHidden(page, i) && !moving.has(i.id));
  return { x: freeX({ ...bounds, x: bounds.x + bounds.width + DUPLICATE_GAP }, obstacles) - bounds.x, y: 0 };
}

/** The first x from `box.x` rightwards where `box` overlaps none of `obstacles`, keeping the duplicate gap. */
export function freeX(box: Rect, obstacles: Rect[]): number {
  let { x } = box;
  for (let tries = 0; tries <= obstacles.length; tries++) {
    const at = { ...box, x };
    const hit = obstacles.filter((o) => intersects(at, o));
    if (hit.length === 0) break;
    x = Math.max(...hit.map((o) => o.x + o.width)) + DUPLICATE_GAP;
  }
  return x;
}

/**
 * The batch that copies `ids` of `source` (twins and a section's content along) by `offset` onto `target` (the same
 * page by default): the copies sit above `target`'s items, each frame or image not in a copied section settles in the
 * section of `target` its middle lands in. `ids` are the copies of `ids` themselves, to select.
 */
export function copyChanges(
  source: Page,
  ids: string[],
  offset: Point,
  newId: () => string,
  target: Page = source,
): { changes: Change[]; ids: string[] } {
  const copies = new Map<string, string>();
  const cloned = cloneItems({ ...source, id: target.id }, movingIds(source, ids), offset, newId, copies);
  const added = new Set(cloned.flatMap((c) => (c.op === 'addSection' ? [c.section.id] : [])));
  const sections = [...target.sections, ...cloned.flatMap((c) => (c.op === 'addSection' ? [c.section] : []))];
  let z = Math.max(0, ...target.frames.map((f) => f.z), ...target.images.map((i) => i.z));
  const settle = <T extends Frame | ImageRef>(item: T): T => {
    const copy = { ...item, z: ++z };
    if (copy.section !== undefined && added.has(copy.section)) return copy;
    const section = sectionUnder(sections, centre(copy));
    if (section) copy.section = section.id;
    else delete copy.section;
    return copy;
  };
  // In stacking order, so the copies keep the originals' order above everything.
  const order = (c: Change) => {
    if (c.op === 'addFrame') return c.frame.z;
    if (c.op === 'addImage') return c.image.z;
    return -1;
  };
  const settled = new Map<Change, Change>();
  for (const c of [...cloned].sort((a, b) => order(a) - order(b))) {
    if (c.op === 'addFrame') settled.set(c, { ...c, frame: settle(c.frame) });
    else if (c.op === 'addImage') settled.set(c, { ...c, image: settle(c.image) });
  }
  return {
    changes: cloned.map((c) => settled.get(c) ?? c),
    ids: ids.flatMap((id) => copies.get(id) ?? []),
  };
}
