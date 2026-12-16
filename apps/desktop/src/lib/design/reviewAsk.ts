// An agent's review ask on the canvas (`ask_user` with `kind: review`): which review the Design view shows for a root,
// and what the review bar reads of the canvas (each asked section's pick, the comments made for it). Not the user →
// agent queue of `asks.ts`, nor the canvas's own comments and picks (`components/design/useReview.ts`).
import { useSyncExternalStore } from 'react';

import type { Ask, AskReply } from '../api';
import { type Camera, fitCamera, type Rect } from './geometry';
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
 * Where an ask's folder opens: a session (its path), or no session, in the repository `repoFocus` when it is a clone,
 * or `null` for the project's own folder (no clone focused).
 */
export type ReviewPlace = { workspace: string | null; repoFocus?: string | null };

/**
 * Where to open an ask's folder. Outside a session the backend gives the focused repository's root (`repos::main_root`):
 * in a project of several, a top-level service's clone (its folder a plain parent), else the project's folder. Inside
 * one, a session's worktree. `'gone'` when no session has that folder any more. The project's own folder takes the
 * focus off any clone, or the Design view would show the clone focused since the ask.
 */
export function reviewWorkspace(
  folder: string,
  project: { path: string | null; services: { id: string; parentId: string | null; folder?: string | null }[] },
  sessions: { path: string; missing: boolean }[],
): ReviewPlace | 'gone' {
  const clone = project.services.find((s) => s.parentId === null && s.folder && sameFolder(s.folder, folder));
  if (clone) return { workspace: null, repoFocus: clone.id };
  if (project.path !== null && sameFolder(folder, project.path)) return { workspace: null, repoFocus: null };
  const session = sessions.find((s) => sameFolder(s.path, folder));
  return session && !session.missing ? { workspace: session.path } : 'gone';
}

/** What to switch to reach `place` from the project as it is: only what differs (the focus may have moved since). */
export function reviewMoves(
  project: { workspace?: string | null; repoFocus?: string | null },
  place: ReviewPlace,
): { workspace?: string | null; repoFocus?: string | null } {
  const moves: { workspace?: string | null; repoFocus?: string | null } = {};
  if ((project.workspace ?? null) !== place.workspace) moves.workspace = place.workspace;
  if (place.repoFocus !== undefined && (project.repoFocus ?? null) !== place.repoFocus)
    moves.repoFocus = place.repoFocus;
  return moves;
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

/** When you last wrote in a comment's thread after `since` (the comment itself or a reply), or null. */
function yoursSince(c: Comment, since: number): number | null {
  const times = [c, ...c.replies].filter((x) => x.author === 'you' && x.at > since).map((x) => x.at);
  return times.length > 0 ? Math.min(...times) : null;
}

/**
 * The comments a review sends, on frames of its sections: yours made after the ask (`since`), and the threads you
 * replied to since (an agent's comment answered); oldest first, a thread at your first reply. Rust sends each with its
 * replies. The agent's own and the ones from before are what it already knew.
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
    .flatMap((c) => {
      const at = inReview.has(c.frame) ? yoursSince(c, since) : null;
      return at === null ? [] : [{ c, at }];
    })
    .sort((a, b) => a.at - b.at)
    .map(({ c }) => c);
}

/** What you last wrote in a review comment's thread: your newest reply, else the comment. */
export function yourWords(c: Comment): string {
  const reply = [...c.replies].reverse().find((r) => r.author === 'you');
  return reply?.body ?? c.body;
}

/**
 * Each asked section still on the ask's page (`pageId`), in the asked order, with the frame picked in it (null: none
 * yet). Rust reads that page only: a section moved to another page is gone.
 */
export function reviewPicks(
  canvas: Canvas,
  pageId: string,
  sections: string[],
): { section: Section; frame: Frame | null }[] {
  const page = canvas.pages.find((p) => p.id === pageId);
  if (!page) return [];
  return sections.flatMap((id) => {
    const section = page.sections.find((s) => s.id === id);
    if (!section) return [];
    const picked = canvas.picks[id];
    const frame = (picked && page.frames.find((f) => f.id === picked)) || null;
    return [{ section, frame }];
  });
}

/** A review goes with a pick, a comment or a non-blank note (the backend refuses an empty one). */
export function canSendReview(picks: { frame: Frame | null }[], note: string, comments = 0): boolean {
  return picks.some((p) => p.frame !== null) || comments > 0 || note.trim() !== '';
}

/**
 * Rust's refusal of a review reply (`asks::model::settle_review`), for the browser backend: a section asked that is not
 * on the canvas (named as the ask named it), a comment sent that was deleted, nothing to say, or a reply of the other
 * kind. No canvas (a folder gone) is a blank one, as a missing file reads in Rust. Null when it settles.
 */
export function reviewRefusal(ask: Ask, reply: AskReply, canvas: Canvas | null): string | null {
  if (ask.body.kind !== reply.kind)
    return "This reply doesn't fit this ask: a questionnaire takes answers, a review takes comments.";
  if (ask.body.kind !== 'review' || reply.kind !== 'review') return null;
  const { page: pageId, sections, sectionNames = [] } = ask.body;
  const page = canvas?.pages.find((p) => p.id === pageId);
  const missing = sections.findIndex((id) => !page?.sections.some((s) => s.id === id));
  if (missing !== -1) {
    const name = JSON.stringify(sectionNames[missing] ?? sections[missing]);
    return `The section ${name} isn't on the canvas anymore: skip this review, or ask the agent for a new one.`;
  }
  if (reply.comments.some((id) => !canvas?.comments.some((c) => c.id === id)))
    return 'A comment of this review was deleted: reopen the review.';
  const picked = sections.some((s) => page?.frames.some((f) => f.id === canvas?.picks[s]));
  if (!picked && reply.comments.length === 0 && !reply.note?.trim())
    return 'A review reply is empty: pick a frame, add a comment or write a note.';
  return null;
}

// ---- Where the bar sits, and what it leaves to see -------------------------------------------------------------------

/** The bar's widest. */
export const REVIEW_BAR_WIDTH = 720;

/**
 * The bar's place on a canvas `width` wide: top centre beside the server bar (its right and bottom edges) when there is
 * room, else under it, compact (a one-line prompt, the actions on the chip row) so it hides less of the canvas.
 */
export function reviewBarPlace(
  width: number,
  serverBar: { right: number; bottom: number },
  barWidth = REVIEW_BAR_WIDTH,
): { top: number; compact: boolean } {
  const left = (width - Math.min(barWidth, width - 16)) / 2;
  if (serverBar.right === 0 || left >= serverBar.right + 8) return { top: 8, compact: false };
  return { top: serverBar.bottom + 8, compact: true };
}

/**
 * The camera that frames `bounds` in the room left between `top` (the bar's bottom edge) and `bottom` pixels above
 * the canvas's foot (the toolbar), `padding` around it.
 */
export function fitBelow(
  bounds: Rect,
  viewport: { width: number; height: number },
  top: number,
  bottom: number,
  padding = 24,
): Camera {
  const room = { width: viewport.width, height: Math.max(1, viewport.height - top - bottom) };
  const camera = fitCamera(bounds, room, padding);
  return { ...camera, y: camera.y + top };
}
