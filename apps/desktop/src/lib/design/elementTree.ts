// What the layers panel shows of the pages' elements: per frame opened there, the paths of the elements opened in it.
// Pure.
import { MAX_OPEN } from './protocol';

/** By frame, the elements opened in its page, by path; a frame not there is closed. */
export type OpenElements = Record<string, string[]>;

/** Opens a frame's elements in the layers, or closes them (it forgets what was open in it). */
export function toggleFrame(open: OpenElements, frameId: string): OpenElements {
  if (!(frameId in open)) return { ...open, [frameId]: [] };
  const { [frameId]: _, ...rest } = open;
  return rest;
}

/** Opens or closes one element. */
export function toggleElement(open: OpenElements, frameId: string, path: string): OpenElements {
  const paths = open[frameId] ?? [];
  const next = paths.includes(path) ? paths.filter((p) => p !== path) : [...paths, path];
  return { ...open, [frameId]: next.slice(-MAX_OPEN) };
}

/** Opens what an element selected in the page is in (`trail`), when its frame's elements are shown. */
export function revealElement(open: OpenElements, frameId: string, trail: string[]): OpenElements {
  const paths = open[frameId];
  if (!paths) return open;
  const missing = trail.filter((p) => !paths.includes(p));
  return missing.length === 0 ? open : { ...open, [frameId]: [...paths, ...missing].slice(-MAX_OPEN) };
}

/** How many times denser the pages are drawn for a canvas at `zoom`: 1, 2 or 4. */
export function sharpness(zoom: number): 1 | 2 | 4 {
  if (zoom <= 1) return 1;
  return zoom <= 2 ? 2 : 4;
}
