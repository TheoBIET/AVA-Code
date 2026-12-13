/*
 * The layers panel's model: the page's items as rows (sections with their frames and images, twins under their main,
 * top-most first), reordering a row (its stacking, and the section it is in), bring to front and send to back,
 * renaming, the eye and the lock, and new pages' names. Each is one batch of `Change`s. Pure, no DOM.
 */
import { itemOf, movingIds } from './selection';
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

/** The z updates that stack `order` (bottom first) as 1, 2, 3…, merged with `sections`' moves; only what changes. */
function restack(order: Stacked[], sections: Map<string, string | null> = new Map()): Change[] {
  const out: Change[] = [];
  order.forEach((item, i) => {
    const z = i + 1;
    const section = sections.get(item.id);
    const moves = section !== undefined && section !== (item.section ?? null);
    if (item.z === z && !moves) return;
    const set: { z?: number; section?: string | null } = {};
    if (item.z !== z) set.z = z;
    if (moves) set.section = section;
    out.push(isFrame(item) ? { op: 'updateFrame', id: item.id, set } : { op: 'updateImage', id: item.id, set });
  });
  return out;
}

/**
 * A row dragged in the layers panel and dropped before the row `before` (null: at the end of the list). Above a frame
 * or an image it joins that row's section (or none) just above it; on a section's row it goes on top of that section;
 * at the end it is loose, under the other loose items. A main brings its twins; sections and twins do not move this
 * way (a twin stays under its main). A picked frame leaving its section is unpicked first.
 */
export function reorderChanges(
  page: Page,
  id: string,
  before: string | null,
  picks: Record<string, string> = {},
): Change[] {
  const item = itemAt(page, id);
  if (!item || mainOf(page, item) !== null) return [];
  const group = new Set(isFrame(item) ? groupOf(page, id) : [id]);
  const rest = stack(page).filter((i) => !group.has(i.id));
  const moving = stack(page).filter((i) => group.has(i.id));

  let section: string | null;
  let at: number;
  if (before === null) {
    section = null;
    const loose = rest.findIndex((i) => containerOf(page, i) === null);
    at = loose < 0 ? 0 : loose;
  } else if (page.sections.some((s) => s.id === before)) {
    section = before;
    const inside = rest.flatMap((i, n) => (containerOf(page, i) === before ? [n] : []));
    at = inside.length > 0 ? Math.max(...inside) + 1 : rest.length;
  } else {
    if (group.has(before)) return [];
    const other = itemAt(page, before);
    if (!other) return [];
    const target = mainOf(page, other) ?? other;
    if (group.has(target.id)) return [];
    section = containerOf(page, target);
    const theirs = new Set(isFrame(target) ? groupOf(page, target.id) : [target.id]);
    at = Math.max(...rest.flatMap((i, n) => (theirs.has(i.id) ? [n] : []))) + 1;
  }
  const order = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  const homes = new Map([...group].map((g) => [g, section]));
  const unpick: Change[] = [];
  for (const g of group) {
    const current = page.frames.find((f) => f.id === g)?.section;
    if (current !== undefined && current !== section && picks[current] === g) {
      unpick.push({ op: 'setPick', section: current, frame: null });
    }
  }
  return [...unpick, ...restack(order, homes)];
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

/** The eye or the lock of one row, toggled. */
export function flagChanges(page: Page, id: string, flag: 'hidden' | 'locked'): Change[] {
  const found = itemOf(page, id);
  if (!found) return [];
  const value = !found.item[flag];
  const set = flag === 'hidden' ? { hidden: value } : { locked: value };
  if (found.kind === 'section') return [{ op: 'updateSection', id, set }];
  if (found.kind === 'frame') return [{ op: 'updateFrame', id, set }];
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
