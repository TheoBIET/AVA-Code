// An agent's review ask on the canvas (`ask_user` with `kind: review`): which review the Design view shows for a root,
// and what the review bar reads of the canvas (each asked section's pick, the comments made for it). Not the user →
// agent queue of `asks.ts`, nor the canvas's own comments and picks (`components/design/useReview.ts`).
import { useSyncExternalStore } from 'react';

import type { Canvas, Comment, Frame, Page, Section } from './types';

/** The review the Design view of `root` shows: its ask, and the page and sections it is about. */
export type ReviewFocus = { askId: string; projectId: string; root: string; page: string; sections: string[] };

/** A folder without its trailing slashes (the root `/` stays). */
function folderKey(path: string): string {
  return path.replace(/\/+$/, '') || '/';
}

/** Whether two absolute folders are the same, written with or without a trailing slash. */
export function sameFolder(a: string, b: string): boolean {
  return folderKey(a) === folderKey(b);
}

/**
 * Where to open an ask's folder: the project's own (no session), one of its sessions (by its path), or `'gone'` when
 * no session has that folder any more.
 */
export function reviewWorkspace(
  folder: string,
  projectPath: string | null,
  sessions: { path: string; missing: boolean }[],
): { workspace: string | null } | 'gone' {
  if (projectPath !== null && sameFolder(folder, projectPath)) return { workspace: null };
  const session = sessions.find((s) => sameFolder(s.path, folder));
  return session && !session.missing ? { workspace: session.path } : 'gone';
}

// ---- The focus: one per root, the last opened wins -------------------------------------------------------------------

const focuses = new Map<string, ReviewFocus>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Shows a review in the Design view of its root, in place of the one it showed. */
export function openReview(focus: ReviewFocus): void {
  focuses.set(folderKey(focus.root), focus);
  emit();
}

/** The review of `askId` is done with (sent, skipped, closed): its root shows none. */
export function closeReview(askId: string): void {
  let changed = false;
  for (const [root, focus] of focuses) {
    if (focus.askId !== askId) continue;
    focuses.delete(root);
    changed = true;
  }
  if (changed) emit();
}

export function focusedReview(root: string): ReviewFocus | null {
  return focuses.get(folderKey(root)) ?? null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The review the Design view of `root` shows, following `openReview` and `closeReview`. */
export function useReviewAsk(root: string): ReviewFocus | null {
  return useSyncExternalStore(subscribe, () => focusedReview(root));
}

// ---- What the bar reads of the canvas --------------------------------------------------------------------------------

/** The section a frame belongs to: its own, else its main frame's (a twin shows the same page). */
function sectionOf(page: Page, frame: Frame): string | undefined {
  if (frame.section) return frame.section;
  const main = frame.twinOf ? page.frames.find((f) => f.id === frame.twinOf) : undefined;
  return main?.section;
}

/**
 * The comments a review sends: yours, made after the ask (`since`), on frames of its sections; oldest first. The
 * agent's own and the ones from before are what it already knew.
 */
export function reviewComments(canvas: Canvas, sections: string[], since: number): Comment[] {
  const wanted = new Set(sections);
  const inReview = new Set<string>();
  for (const page of canvas.pages) {
    for (const frame of page.frames) {
      const section = sectionOf(page, frame);
      if (section && wanted.has(section)) inReview.add(frame.id);
    }
  }
  return canvas.comments
    .filter((c) => c.author === 'you' && c.at > since && inReview.has(c.frame))
    .sort((a, b) => a.at - b.at);
}

/** Each asked section still on the canvas, in the asked order, with the frame picked in it (null: none yet). */
export function reviewPicks(canvas: Canvas, sections: string[]): { section: Section; frame: Frame | null }[] {
  return sections.flatMap((id) => {
    for (const page of canvas.pages) {
      const section = page.sections.find((s) => s.id === id);
      if (!section) continue;
      const picked = canvas.picks[id];
      const frame = (picked && page.frames.find((f) => f.id === picked)) || null;
      return [{ section, frame }];
    }
    return [];
  });
}

/** A review goes with a pick, a comment or a non-blank note (the backend refuses an empty one). */
export function canSendReview(picks: { frame: Frame | null }[], note: string, comments = 0): boolean {
  return picks.some((p) => p.frame !== null) || comments > 0 || note.trim() !== '';
}
