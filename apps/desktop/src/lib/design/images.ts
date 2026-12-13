/*
 * Image references put on the canvas: dropped from Finder, pasted, or picked with the I tool. Each is kept by the
 * backend in `.ava/design/assets/` first; then it lands at the drop point at its natural size (at most 1600 px wide),
 * named after its file. Pure, no DOM.
 */
import type { Point } from './geometry';
import { MAX_NAME } from './layers';
import type { Change, ImageRef, Page } from './types';

/** The widest an image lands; bigger ones are scaled down with their ratio. */
export const IMAGE_MAX_WIDTH = 1600;
/** The backend keeps assets up to this size (`design_media_save`). */
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** The side of an image that says no size (an SVG without one). */
const FALLBACK_SIZE = 400;
/** The space between images dropped together. */
const GAP = 40;

const EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'];
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'];

/** Whether a file is one of the kinds the backend keeps (png, jpg, gif, webp, svg), by its type or its extension. */
export function isImageFile(file: { name: string; type: string }): boolean {
  if (TYPES.includes(file.type)) return true;
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  return file.type === '' && EXTENSIONS.includes(ext);
}

/** The size an image lands at: its own, at most `IMAGE_MAX_WIDTH` wide (keeping its ratio), in whole pixels. */
export function imageSize(natural: { width: number; height: number }): { width: number; height: number } {
  const { width, height } = natural;
  if (!(width > 0) || !(height > 0)) return { width: FALLBACK_SIZE, height: FALLBACK_SIZE };
  const scale = Math.min(1, IMAGE_MAX_WIDTH / width);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** An image's name: its file's, without folders or extension; "Pasted image" for a paste or a file without a name. */
export function imageName(file: string | null, pasted = false): string {
  const base = file?.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  const name = (dot > 0 ? base.slice(0, dot) : base).trim();
  // A screenshot pasted from the clipboard comes as a generic "image.png"; a file copied in Finder keeps its name.
  if (!name || (pasted && name.toLowerCase() === 'image')) return 'Pasted image';
  return [...name].slice(0, MAX_NAME).join('');
}

/** An image kept by the backend, ready to place: its asset, its name and its natural size. */
export type Placed = { file: string; name: string; width: number; height: number };

const inside = (p: Point, r: { x: number; y: number; width: number; height: number }) =>
  p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;

/**
 * The batch that puts `images` on the page: the first centred on `at` (world coordinates), the others in a row to its
 * right, all above everything; an image whose middle lands in a visible, unlocked section joins it. `ids` are the new images.
 */
export function placeImages(
  page: Page,
  images: Placed[],
  at: Point,
  newId: () => string,
): { changes: Change[]; ids: string[] } {
  let z = Math.max(0, ...page.frames.map((f) => f.z), ...page.images.map((i) => i.z));
  let left: number | null = null;
  const changes: Change[] = [];
  const ids: string[] = [];
  for (const placed of images) {
    const { width, height } = imageSize(placed);
    const x: number = left ?? Math.round(at.x - width / 2);
    const y = Math.round(at.y - height / 2);
    left = x + width + GAP;
    const middle = { x: x + width / 2, y: y + height / 2 };
    const section = [...page.sections].reverse().find((s) => !s.hidden && !s.locked && inside(middle, s));
    const image: ImageRef = { id: newId(), name: placed.name, file: placed.file, x, y, width, height, z: ++z };
    if (section) image.section = section.id;
    changes.push({ op: 'addImage', page: page.id, image });
    ids.push(image.id);
  }
  return { changes, ids };
}
