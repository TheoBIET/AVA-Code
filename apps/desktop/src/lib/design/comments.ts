// Comments anchored to an element of a frame's page: what a new one keeps of the element, which anchors a frame agent
// tracks, and where each comment's pin sits on the canvas.
import type { Point } from './geometry';
import { pinPoint } from './pins';
import type { ElementFacts, FrameRect } from './protocol';
import { isHidden } from './selection';
import type { Anchor, Comment, Page } from './types';

/** The most of an element's text a comment keeps: enough to recognise it. */
const MAX_ANCHOR_TEXT = 280;

/** What a comment keeps of the element it points at: its path, component, owners, text and box in the document. */
export function anchorOf(facts: ElementFacts): Anchor {
  const anchor: Anchor = { path: facts.path, owners: [...facts.owners], rect: { ...facts.docRect } };
  if (facts.component) anchor.component = facts.component;
  if (facts.text) anchor.text = facts.text.slice(0, MAX_ANCHOR_TEXT);
  return anchor;
}

/** The user's new comment on an element of `frame`, with the capture saved for it (when there is one). */
export function newComment(
  id: string,
  frame: string,
  facts: ElementFacts,
  capture: string | null,
  body: string,
  at: number,
): Comment {
  const comment: Comment = {
    id,
    frame,
    anchor: anchorOf(facts),
    author: 'you',
    body: body.trim(),
    at,
    replies: [],
  };
  if (capture) comment.capture = capture;
  return comment;
}

/** The anchors a frame's agent tracks for its comments (resolved ones too: their pins stay, faint). */
export function trackedAnchors(comments: Comment[], frameId: string): { id: string; path: string }[] {
  return comments.flatMap((c) => (c.frame === frameId && c.anchor ? [{ id: c.id, path: c.anchor.path }] : []));
}

export type PinView = {
  id: string;
  /** Its number on the canvas: its place among all the canvas's comments, from 1. */
  number: number;
  frame: string;
  /** In the world. */
  point: Point;
  resolved: boolean;
  /** The frame agent no longer finds the element: the pin stays where it was last known. */
  gone: boolean;
};

/**
 * The pins of the comments on `page`'s visible frames. `tracked` is what each frame's agent says of its anchors (a rect
 * relative to the viewport, or null when the element is gone; nothing while the frame is not live), `scrolls` each
 * frame's scroll. A pin sits at its element's top right; an element scrolled out of view has no pin, one that is gone
 * keeps its stored place (or the frame's top right when that is out of view), a comment without an anchor pins the
 * frame's top right.
 */
export function commentPins(
  page: Page,
  comments: Comment[],
  tracked: Record<string, Record<string, FrameRect | null>>,
  scrolls: Record<string, Point>,
): PinView[] {
  const frames = new Map(page.frames.filter((f) => !isHidden(page, f)).map((f) => [f.id, f]));
  const pins: PinView[] = [];
  comments.forEach((comment, index) => {
    const frame = frames.get(comment.frame);
    if (!frame) return;
    const corner = { x: frame.x + frame.width, y: frame.y };
    const resolved = comment.resolved === true;
    const view = (point: Point, gone: boolean): PinView => ({
      id: comment.id,
      number: index + 1,
      frame: frame.id,
      point,
      resolved,
      gone,
    });
    if (!comment.anchor) {
      pins.push(view(corner, false));
      return;
    }
    const live = tracked[frame.id]?.[comment.id];
    const scroll = scrolls[frame.id] ?? { x: 0, y: 0 };
    if (live === null) {
      pins.push(view(pinPoint(frame, comment.anchor, null, scroll) ?? corner, true));
      return;
    }
    const point = pinPoint(frame, comment.anchor, live ?? null, scroll);
    if (point) pins.push(view(point, false));
  });
  return pins;
}

/** What the frames' agents said of the comments' elements: their rects (`anchors`) and the pages' scroll. */
export type AgentReports = {
  tracked: Record<string, Record<string, FrameRect | null>>;
  scrolls: Record<string, Point>;
};

function without<T>(map: Record<string, T>, keep: (frameId: string) => boolean): Record<string, T> {
  const kept = Object.entries(map).filter(([id]) => keep(id));
  return kept.length === Object.keys(map).length ? map : Object.fromEntries(kept);
}

/** A frame's page loaded again (`ready`): what the previous page said, its rects and its scroll, no longer holds. */
export function pageReloaded(reports: AgentReports, frameId: string): AgentReports {
  if (!(frameId in reports.tracked) && !(frameId in reports.scrolls)) return reports;
  const keep = (id: string) => id !== frameId;
  return { tracked: without(reports.tracked, keep), scrolls: without(reports.scrolls, keep) };
}

/**
 * Frames whose page was let go (only `mounted` keep theirs): their agent no longer tracks anything, but their last
 * scroll stays, as their thumbnail shows the page scrolled that far.
 */
export function pagesLetGo(reports: AgentReports, mounted: ReadonlySet<string>): AgentReports {
  const tracked = without(reports.tracked, (id) => mounted.has(id));
  return tracked === reports.tracked ? reports : { ...reports, tracked };
}

/**
 * The composer once the comment it sent was refused (too long, the design moved): opened again with its text under a
 * new key, unless another one opened meanwhile.
 */
export function reopenRefused<C extends { key: string }>(
  current: C | null,
  sent: C,
  body: string,
  key: string,
): C | (C & { draft: string }) {
  return current ?? { ...sent, key, draft: body };
}
