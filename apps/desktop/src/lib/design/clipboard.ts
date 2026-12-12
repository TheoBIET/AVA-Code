/*
 * The design clipboard: what ⌘C copied on the canvas, kept in memory for the session so ⌘V can paste it into any
 * design, of this project or another. The system clipboard is left alone.
 */
import type { Clip } from './edits';

let held: Clip | null = null;

export const designClipboard = {
  /** What was copied last; null before the first copy. */
  get(): Clip | null {
    return held;
  },
  set(clip: Clip) {
    held = clip;
  },
};
