/*
 * The layers panel's model: the page's items as rows (sections with their frames and images, twins under their main,
 * top-most first), reordering a row (its stacking, and the section it is in), bring to front and send to back,
 * renaming, the eye and the lock, and new pages' names. Each is one batch of `Change`s. Pure, no DOM.
 */
import type { Rect } from './geometry';
import { unionRect } from './geometry';
import { DUPLICATE_GAP, freeX, isHidden, itemOf, movingIds } from './selection';
import { groupOf } from './twins';
import type { Change, Frame, ImageRef, Page } from './types';

export type LayerRow = {
  id: string;
  kind: 'section' | 'frame' | 'image';
  name: string;
  depth: 0 | 1 | 2;
  hidden: boolean;
  locked: boolean;
  twinOf: string | null;
};

/** A name's longest, in characters (Rust's `MAX_NAME`). */
export const MAX_NAME = 120;

type Stacked = Frame | ImageRef;

const isFrame = (item: Stacked): item is Frame => 'url' in item;

/** The frame or image `id` of the page. */
const itemAt = (page: Page, id: string): Stacked | null =>
  page.frames.find((f) => f.id === id) ?? page.images.find((i) => i.id === id) ?? null;

/** The frames and images of the page from the bottom up: by z, then in the page's order. */
function stack(page: Page): Stacked[] {
  const items: Stacked[] = [...page.frames, ...page.images];
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => a.item.z - b.item.z || a.i - b.i)
    .map((x) => x.item);
}

/** The frame's main when it is a twin of a frame on the page, else null. */
function mainOf(page: Page, item: Stacked): Frame | null {
  if (!isFrame(item) || item.twinOf === undefined) return null;
  return page.frames.find((f) => f.id === item.twinOf && f.twinOf === undefined) ?? null;
}

/** The section a row sits in: its own (when it is on the page), its main's for a twin. */
function containerOf(page: Page, item: Stacked): string | null {
  const owner = mainOf(page, item) ?? item;
  const section = owner.section;
  return section !== undefined && page.sections.some((s) => s.id === section) ? section : null;
}

const rowOf = (item: { id: string; name: string; hidden?: boolean; locked?: boolean }, kind: LayerRow['kind']) => ({
  id: item.id,
  kind,
  name: item.name,
  hidden: item.hidden === true,
  locked: item.locked === true,
});

/**
 * The layers panel's rows: the sections in the page's order, each with its frames and images by z (top-most first,
 * each main followed by its twins), then the loose frames and images the same way.
 */
export function layerRows(page: Page): LayerRow[] {
  const top = [...stack(page)].reverse();
  const rowsIn = (section: string | null, depth: 0 | 1): LayerRow[] =>
    top
      .filter((item) => mainOf(page, item) === null && containerOf(page, item) === section)
      .flatMap((item) => {
        const kind = isFrame(item) ? 'frame' : 'image';
        const twins = isFrame(item) ? top.filter((t) => isFrame(t) && mainOf(page, t)?.id === item.id) : [];
        return [
          { ...rowOf(item, kind), depth, twinOf: null },
          ...twins.map((t) => ({
            ...rowOf(t, 'frame'),
            depth: depth === 0 ? (1 as const) : (2 as const),
            twinOf: item.id,
          })),
        ];
      });
  return [
    ...page.sections.flatMap((s) => [{ ...rowOf(s, 'section'), depth: 0 as const, twinOf: null }, ...rowsIn(s.id, 1)]),
    ...rowsIn(null, 0),
  ];
}

/** What a restack also changes for some items: their section, their place. */
type Moves = { sections?: Map<string, string | null>; places?: Map<string, { x: number; y: number }> };

/** The z updates that stack `order` (bottom first) as 1, 2, 3…, merged with `moves`; only what changes. */
function restack(order: Stacked[], { sections = new Map(), places = new Map() }: Moves = {}): Change[] {
  const out: Change[] = [];
  order.forEach((item, i) => {
    const z = i + 1;
    const section = sections.get(item.id);
    const rehomed = section !== undefined && section !== (item.section ?? null);
    const place = places.get(item.id);
    if (item.z === z && !rehomed && !place) return;
    const set: { z?: number; section?: string | null; x?: number; y?: number } = {};
    if (item.z !== z) set.z = z;
    if (rehomed) set.section = section;
    if (place) {
      set.x = place.x;
      set.y = place.y;
    }
    out.push(isFrame(item) ? { op: 'updateFrame', id: item.id, set } : { op: 'updateImage', id: item.id, set });
  });
  return out;
}

/** The space a section keeps around a frame put in it from the layers. */
const SECTION_PAD = 64;

const middleIn = (r: Rect, s: Rect) => {
  const x = r.x + r.width / 2;
  const y = r.y + r.height / 2;
  return x >= s.x && x <= s.x + s.width && y >= s.y && y <= s.y + s.height;
};
const holds = (s: Rect, r: Rect) =>
  r.x >= s.x && r.y >= s.y && r.x + r.width <= s.x + s.width && r.y + r.height <= s.y + s.height;

/**
 * Where a group put in `section` from the layers goes, so it sits where it now belongs: in the section's box, right
 * of its frames and images (past whatever is there, as ⌘D does; the section grows around it), or, for no section,
 * right of every section. A group already in place stays.
 */
function placeIn(
  page: Page,
  group: Set<string>,
  section: string | null,
): { places: Map<string, { x: number; y: number }>; grow: Change[] } {
  const none = { places: new Map<string, { x: number; y: number }>(), grow: [] };
  const items = [...page.frames, ...page.images].filter((i) => group.has(i.id));
  const box = unionRect(items);
  if (!box) return none;
  const others = [...page.frames, ...page.images].filter((i) => !group.has(i.id) && !isHidden(page, i));
  const target = section === null ? null : page.sections.find((s) => s.id === section);
  let at: { x: number; y: number };
  if (target) {
    if (holds(target, box)) return none;
    const members = unionRect(others.filter((i) => containerOf(page, i) === target.id));
    at = members
      ? { x: members.x + members.width + DUPLICATE_GAP, y: members.y }
      : { x: target.x + SECTION_PAD, y: target.y + SECTION_PAD };
  } else {
    if (!page.sections.some((s) => middleIn(box, s))) return none;
    const all = unionRect(page.sections);
    if (!all) return none;
    at = { x: all.x + all.width + DUPLICATE_GAP, y: box.y };
  }
  const x = Math.round(freeX({ ...box, ...at }, others));
  const y = Math.round(at.y);
  const dx = x - box.x;
  const dy = y - box.y;
  const places = new Map(items.map((i) => [i.id, { x: i.x + dx, y: i.y + dy }]));
  const grow: Change[] = [];
  if (target) {
    const right = Math.max(target.x + target.width, x + box.width + SECTION_PAD);
    const bottom = Math.max(target.y + target.height, y + box.height + SECTION_PAD);
    const width = right - target.x;
    const height = bottom - target.y;
    if (width !== target.width || height !== target.height) {
      grow.push({ op: 'updateSection', id: target.id, set: { width, height } });
    }
  }
  return { places, grow };
}

/** Where a layers drop puts a row: before or after another row, on top of a section, or at the end of the list. */
type DropTarget = { before: string } | { after: string } | { into: string } | { end: true };

function reorderTo(page: Page, id: string, to: DropTarget, picks: Record<string, string>): Change[] {
  const item = itemAt(page, id);
  if (!item || mainOf(page, item) !== null) return [];
  const group = new Set(isFrame(item) ? groupOf(page, id) : [id]);
  const rest = stack(page).filter((i) => !group.has(i.id));
  const moving = stack(page).filter((i) => group.has(i.id));

  let section: string | null;
  let at: number;
  if ('end' in to) {
    section = null;
    const loose = rest.findIndex((i) => containerOf(page, i) === null);
    at = loose < 0 ? 0 : loose;
  } else if ('into' in to) {
    section = to.into;
    const inside = rest.flatMap((i, n) => (containerOf(page, i) === to.into ? [n] : []));
    at = inside.length > 0 ? Math.max(...inside) + 1 : rest.length;
  } else {
    const ref = 'before' in to ? to.before : to.after;
    if (group.has(ref)) return [];
    const other = itemAt(page, ref);
    if (!other) return [];
    const target = mainOf(page, other) ?? other;
    if (group.has(target.id)) return [];
    section = containerOf(page, target);
    const theirs = new Set(isFrame(target) ? groupOf(page, target.id) : [target.id]);
    const spots = rest.flatMap((i, n) => (theirs.has(i.id) ? [n] : []));
    // Above a row is just over its group in the stack; below it, just under.
    at = 'before' in to ? Math.max(...spots) + 1 : Math.min(...spots);
  }
  const order = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  const sections = new Map([...group].map((g) => [g, section]));
  const unpick: Change[] = [];
  for (const g of group) {
    const current = page.frames.find((f) => f.id === g)?.section;
    if (current !== undefined && current !== section && picks[current] === g) {
      unpick.push({ op: 'setPick', section: current, frame: null });
    }
  }
  const moved = containerOf(page, item) !== section;
  const { places, grow } = moved ? placeIn(page, group, section) : { places: undefined, grow: [] };
  return [...unpick, ...grow, ...restack(order, { sections, places })];
}

/**
 * A row dragged in the layers panel and dropped before the row `before` (null: at the end of the list). Above a frame
 * or an image it joins that row's section (or none) just above it; on a section's row it goes on top of that section;
 * at the end it is loose, under the other loose items. A main brings its twins; sections and twins do not move this
 * way (a twin stays under its main). A group that changes section also moves there on the canvas: into the section's
 * box (right of its frames, the section growing around it), or out of every section. A picked frame leaving its
 * section is unpicked first.
 */
export function reorderChanges(
  page: Page,
  id: string,
  before: string | null,
  picks: Record<string, string> = {},
): Change[] {
  if (before === null) return reorderTo(page, id, { end: true }, picks);
  if (page.sections.some((s) => s.id === before)) return reorderTo(page, id, { into: before }, picks);
  return reorderTo(page, id, { before }, picks);
}

/** A row dropped under the row `after` (the last of its list): it joins that row's section, just below it. */
export function reorderAfterChanges(
  page: Page,
  id: string,
  after: string,
  picks: Record<string, string> = {},
): Change[] {
  return reorderTo(page, id, { after }, picks);
}

/** The frames and images `ids` stand for: themselves, their twins, a section's content. */
function stackedOf(page: Page, ids: string[]): Set<string> {
  const stacked = new Set([...page.frames, ...page.images].map((i) => i.id));
  return new Set(movingIds(page, ids).filter((id) => stacked.has(id)));
}

/** Bring to front: the selection (twins and sections' content along) above every other frame and image. */
export function frontChanges(page: Page, ids: string[]): Change[] {
  const moved = stackedOf(page, ids);
  const order = stack(page);
  return restack([...order.filter((i) => !moved.has(i.id)), ...order.filter((i) => moved.has(i.id))]);
}

/** Send to back: the selection under every other frame and image (z stays from 1 up). */
export function backChanges(page: Page, ids: string[]): Change[] {
  const moved = stackedOf(page, ids);
  const order = stack(page);
  return restack([...order.filter((i) => moved.has(i.id)), ...order.filter((i) => !moved.has(i.id))]);
}

/**
 * What a rename field's text gives: trimmed, control characters as spaces, at most `MAX_NAME` characters (Rust counts
 * characters); null when there is nothing to do (empty, or the name it has).
 */
/** What a rename field closed with: its text, or null when it was cancelled or left as it opened. */
export function editedName(value: string | null, initial: string): string | null {
  return value === null || value === initial ? null : value;
}

/** A field's text once its value changed from `before` to `next`: the new value, unless the user typed in it. */
export function draftAfter(draft: string, before: string, next: string): string {
  return draft === before ? next : draft;
}

export function renameValue(input: string, current: string): string | null {
  // Tabs and line breaks pasted into a name become spaces.
  const control = (c: string) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127;
  let clean = '';
  for (const c of input) {
    if (!control(c)) clean += c;
    else if (!clean.endsWith(' ')) clean += ' ';
  }
  clean = clean.trim();
  if (!clean) return null;
  const name = [...clean].slice(0, MAX_NAME).join('').trimEnd();
  return name === current ? null : name;
}

/** The change that names the item `id` of the page, whatever its kind. */
export function renameChange(page: Page, id: string, name: string): Change | null {
  const found = itemOf(page, id);
  if (!found) return null;
  if (found.kind === 'section') return { op: 'updateSection', id, set: { name } };
  if (found.kind === 'frame') return { op: 'updateFrame', id, set: { name } };
  return { op: 'updateImage', id, set: { name } };
}

/** The eye or the lock of one row, toggled; a frame's twins go with it (they show and lock as one group). */
export function flagChanges(page: Page, id: string, flag: 'hidden' | 'locked'): Change[] {
  const found = itemOf(page, id);
  if (!found) return [];
  const value = !found.item[flag];
  const set = flag === 'hidden' ? { hidden: value } : { locked: value };
  if (found.kind === 'section') return [{ op: 'updateSection', id, set }];
  if (found.kind === 'frame') return groupOf(page, id).map((f): Change => ({ op: 'updateFrame', id: f, set }));
  return [{ op: 'updateImage', id, set }];
}

/** A new page's name: "Page N", N one past the page count and past every "Page N" taken. */
export function newPageName(pages: { name: string }[]): string {
  const taken = new Set(pages.map((p) => p.name));
  let n = pages.length + 1;
  for (const p of pages) {
    const m = /^Page (\d+)$/.exec(p.name);
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  while (taken.has(`Page ${n}`)) n += 1;
  return `Page ${n}`;
}
