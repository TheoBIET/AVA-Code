/*
 * Copy and paste on the canvas, through the system clipboard as text: JSON marked `ava-canvas/1` with the copied
 * items (twins and a section's frames and images along), so a copy survives switching sessions and pastes into another
 * canvas. Any other text is not ours (`readItems` says null): an image or a link pasted is the canvas's to place
 * (Task 12). Pure, no DOM.
 */
import { type Point } from './geometry';
import { copyChanges, movingIds } from './selection';
import type { Change, Frame, ImageRef, Page, Section } from './types';

export const CLIPBOARD_TYPE = 'ava-canvas/1';

/** What a paste puts down: the copied items as a page of their own, and which of them were selected. */
export type Copied = { page: Page; ids: string[] };

/** Clipboard text longer than this, or holding more items, is not read (a canvas keeps 400 frames at most). */
const MAX_TEXT = 2_000_000;
const MAX_ITEMS = 400;

/** How far a paste on the page it was copied from lands from the original. */
export const PASTE_OFFSET = 40;

/** The clipboard text for `ids` of `page`. */
export function copyItems(page: Page, ids: string[]): string {
  const kept = new Set(movingIds(page, ids));
  const copied: Page = {
    id: page.id,
    name: page.name,
    sections: page.sections.filter((s) => kept.has(s.id)),
    frames: page.frames.filter((f) => kept.has(f.id)),
    images: page.images.filter((i) => kept.has(i.id)),
  };
  return JSON.stringify({ type: CLIPBOARD_TYPE, page: copied, ids: ids.filter((id) => kept.has(id)) });
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === 'string';

/** The fields every item has, read from clipboard data; null when one is missing or wrong. */
function boxOf(v: unknown) {
  if (!isObject(v)) return null;
  const { id, name, x, y, width, height } = v;
  if (!str(id) || !str(name) || !num(x) || !num(y) || !num(width) || !num(height)) return null;
  const out: { id: string; name: string; x: number; y: number; width: number; height: number } & {
    hidden?: boolean;
    locked?: boolean;
    section?: string;
  } = { id, name, x, y, width, height };
  if (v.hidden === true) out.hidden = true;
  if (v.locked === true) out.locked = true;
  if (str(v.section)) out.section = v.section;
  return out;
}

function sectionOf(v: unknown): Section | null {
  const box = boxOf(v);
  if (!box) return null;
  const { section: _, ...rest } = box;
  return rest;
}

function frameOf(v: unknown): Frame | null {
  const box = boxOf(v);
  if (!box || !isObject(v) || !str(v.url) || !num(v.z)) return null;
  const frame: Frame = { ...box, url: v.url, z: v.z };
  if (str(v.variant)) frame.variant = v.variant;
  if (str(v.twinOf)) frame.twinOf = v.twinOf;
  return frame;
}

function imageOf(v: unknown): ImageRef | null {
  const box = boxOf(v);
  if (!box || !isObject(v) || !str(v.file) || !num(v.z)) return null;
  return { ...box, file: v.file, z: v.z };
}

/** Each entry of `value` read by `read`, only known fields kept; null unless it is a list of good entries. */
function listOf<T>(value: unknown, read: (v: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (const v of value) {
    const item = read(v);
    if (!item) return null;
    out.push(item);
  }
  return out;
}

/** The items of clipboard text AVA's canvas wrote; null for any other text. */
export function readItems(text: string): Copied | null {
  if (text.length > MAX_TEXT) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(data) || data.type !== CLIPBOARD_TYPE || !isObject(data.page) || !Array.isArray(data.ids)) return null;
  const p = data.page;
  const count = [p.sections, p.frames, p.images].reduce<number>((n, l) => n + (Array.isArray(l) ? l.length : 0), 0);
  if (count > MAX_ITEMS) return null;
  const sections = listOf(p.sections, sectionOf);
  const frames = listOf(p.frames, frameOf);
  const images = listOf(p.images, imageOf);
  if (typeof p.id !== 'string' || !sections || !frames || !images) return null;
  const page: Page = { id: p.id, name: typeof p.name === 'string' ? p.name : '', sections, frames, images };
  const known = new Set([...sections, ...frames, ...images].map((i) => i.id));
  const ids = data.ids.filter((id): id is string => typeof id === 'string' && known.has(id));
  return ids.length > 0 ? { page, ids } : null;
}

/**
 * The batch that pastes `copied` on `target`, and the pasted copies of what was selected: 40 px down and right of the
 * originals on their own page, in place with ⇧⌘V or on another page.
 */
export function pasteItems(
  target: Page,
  copied: Copied,
  inPlace: boolean,
  newId: () => string,
): { changes: Change[]; ids: string[] } {
  const shift = inPlace || copied.page.id !== target.id ? 0 : PASTE_OFFSET;
  const offset: Point = { x: shift, y: shift };
  return copyChanges(copied.page, copied.ids, offset, newId, target);
}

export function pasteChanges(target: Page, copied: Copied, inPlace: boolean, newId: () => string): Change[] {
  return pasteItems(target, copied, inPlace, newId).changes;
}
