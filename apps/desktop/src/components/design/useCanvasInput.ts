import { useCallback, useRef, useState } from 'react';

import type { RunEdit } from '@/lib/design/editQueue';
import {
  type Camera,
  type Distance,
  distances,
  type Guide,
  type Handle,
  type Point,
  type Rect,
  rectFromPoints,
  rectToWorld,
  resizeRect,
  screenToWorld,
  unionRect,
} from '@/lib/design/geometry';
import {
  copyChanges,
  guidesFor,
  itemsLabel,
  keepUnflipped,
  marqueeSelect,
  measureTargets,
  moveChanges,
  movingIds,
  resizeChanges,
  resizePreview,
  selectionBounds,
  snapMove,
  snapResizePoint,
  snapTargets,
  toggleId,
} from '@/lib/design/selection';
import type { Page } from '@/lib/design/types';

/** How far a press moves before it is a drag, in pixels. */
const DRAG_SLOP = 3;

/** What a gesture shows before it is kept: items at their new place, copies to be, guides, gaps and the marquee. */
export type Preview = {
  /** World boxes of the items the gesture moves or resizes. */
  boxes: Record<string, Rect>;
  /** World boxes where an ⌥-drag's copies will land. */
  ghosts: Rect[];
  guides: Guide[];
  distances: Distance[];
  /** The marquee, in the canvas's pixels. */
  marquee: Rect | null;
  /** A move or a resize under way (the align strip waits; a move hides the handles). */
  mode: 'move' | 'resize' | null;
};

const EMPTY: Preview = { boxes: {}, ghosts: [], guides: [], distances: [], marquee: null, mode: null };

type Gesture =
  | {
      kind: 'press';
      from: Point;
      ids: string[];
      /** The item pressed in a selection of several: a click without a drag selects it alone. */
      only: string | null;
    }
  | {
      kind: 'move';
      from: Point;
      ids: string[];
      moving: Set<string>;
      start: Rect;
      boxes: Record<string, Rect>;
      targets: Rect[];
      delta: Point;
      copy: boolean;
    }
  | { kind: 'resize'; handle: Handle; from: Rect; ids: string[]; targets: Rect[]; boxes: Record<string, Rect> }
  | { kind: 'marquee'; from: Point; base: string[] };

export type CanvasInputOptions = {
  page: Page | undefined;
  camera: Camera;
  selected: string[];
  select: (ids: string[]) => void;
  /** Keeps an edit, built from the newest canvas once the edits before it are kept. */
  run: RunEdit;
  newId: () => string;
};

/** A handle element's `data-handle` ("0,1" is the bottom left corner). */
function readHandle(value: string | undefined): Handle | null {
  const [x, y] = (value ?? '').split(',').map(Number);
  const ok = (n: number | undefined): n is 0 | 0.5 | 1 => n === 0 || n === 0.5 || n === 1;
  return ok(x) && ok(y) ? { x, y } : null;
}

/**
 * The move tool's pointer: a click selects (shift toggles), a drag on the canvas draws a marquee, a drag of the
 * selection moves it with its twins and its sections' content, snapping to other items' edges and middles with smart
 * guides and gaps; ⌥ copies instead; the handles resize (⇧ keeps the ratio). Everything shows locally while the
 * pointer is down and is kept on release as one batch.
 */
export function useCanvasInput({ page, camera, selected, select, run, newId }: CanvasInputOptions) {
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<Preview>(EMPTY);
  const [hover, setHover] = useState<string | null>(null);

  /** A press of the move tool at `at` (the canvas's pixels). Returns whether it started a gesture. */
  const down = useCallback(
    (e: { target: EventTarget | null; shiftKey: boolean }, at: Point): boolean => {
      if (!page) return false;
      const target = e.target instanceof Element ? e.target : null;
      const handle = readHandle(target?.closest<HTMLElement>('[data-handle]')?.dataset.handle);
      if (handle) {
        const from = selectionBounds(page, selected);
        if (!from) return false;
        gesture.current = {
          kind: 'resize',
          handle,
          from,
          ids: selected,
          targets: snapTargets(page, new Set(selected)),
          boxes: {},
        };
        return true;
      }
      const id = target?.closest<HTMLElement>('[data-select-id]')?.dataset.selectId;
      if (id) {
        if (e.shiftKey) {
          const ids = toggleId(selected, id);
          select(ids);
          if (!ids.includes(id)) return false;
          gesture.current = { kind: 'press', from: at, ids, only: null };
        } else if (selected.includes(id)) {
          gesture.current = { kind: 'press', from: at, ids: selected, only: selected.length > 1 ? id : null };
        } else {
          select([id]);
          gesture.current = { kind: 'press', from: at, ids: [id], only: null };
        }
        return true;
      }
      const base = e.shiftKey ? selected : [];
      if (!e.shiftKey) select([]);
      gesture.current = { kind: 'marquee', from: at, base };
      return true;
    },
    [page, selected, select],
  );

  /** The pointer moved with `at` (the canvas's pixels); `alt` copies, `shift` keeps a resize's ratio. */
  const move = useCallback(
    (e: { altKey: boolean; shiftKey: boolean }, at: Point) => {
      const g = gesture.current;
      if (!g || !page) return;
      if (g.kind === 'marquee') {
        const box = rectFromPoints(g.from, at);
        if (box.width < DRAG_SLOP && box.height < DRAG_SLOP) return;
        const hits = [...new Set([...g.base, ...marqueeSelect(page, rectToWorld(box, camera))])];
        if (hits.length !== selected.length || hits.some((id, i) => id !== selected[i])) select(hits);
        setPreview({ ...EMPTY, marquee: box });
        return;
      }
      if (g.kind === 'resize') {
        const snapped = snapResizePoint(screenToWorld(at, camera), g.handle, g.targets, camera.zoom);
        const pointer = keepUnflipped(g.from, g.handle, snapped);
        const to = resizeRect(g.from, g.handle, pointer, e.shiftKey);
        g.boxes = resizePreview(page, g.ids, g.from, to, g.handle);
        const bounds = unionRect(Object.values(g.boxes));
        setPreview({ ...EMPTY, boxes: g.boxes, guides: bounds ? guidesFor(bounds, g.targets) : [], mode: 'resize' });
        return;
      }
      let m = g;
      if (m.kind === 'press') {
        if (Math.hypot(at.x - m.from.x, at.y - m.from.y) < DRAG_SLOP) return;
        const moving = new Set(movingIds(page, m.ids));
        const items = [...page.sections, ...page.frames, ...page.images].filter((i) => moving.has(i.id));
        const start = unionRect(items);
        if (!start) return;
        const boxes: Record<string, Rect> = {};
        for (const i of items) boxes[i.id] = { x: i.x, y: i.y, width: i.width, height: i.height };
        m = {
          kind: 'move',
          from: m.from,
          ids: m.ids,
          moving,
          start,
          boxes,
          targets: snapTargets(page, moving),
          delta: { x: 0, y: 0 },
          copy: false,
        };
        gesture.current = m;
      }
      const raw = { x: (at.x - m.from.x) / camera.zoom, y: (at.y - m.from.y) / camera.zoom };
      const moved = { ...m.start, x: m.start.x + raw.x, y: m.start.y + raw.y };
      const snapped = snapMove(moved, m.targets, camera.zoom);
      m.delta = { x: Math.round(raw.x + snapped.dx), y: Math.round(raw.y + snapped.dy) };
      m.copy = e.altKey;
      const shifted = (r: Rect) => ({ ...r, x: r.x + m.delta.x, y: r.y + m.delta.y });
      const bounds = shifted(m.start);
      const boxes: Record<string, Rect> = {};
      for (const [id, r] of Object.entries(m.boxes)) boxes[id] = shifted(r);
      const measure = measureTargets(page, m.moving, bounds);
      setPreview({
        boxes: m.copy ? {} : boxes,
        ghosts: m.copy ? Object.values(boxes) : [],
        guides: snapped.guides,
        distances: distances(bounds, measure.others, measure.container),
        marquee: null,
        mode: 'move',
      });
    },
    [page, camera, selected, select],
  );

  /** The pointer was released: the gesture is kept as one batch. */
  const up = useCallback(async () => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || !page) {
      setPreview(EMPTY);
      return;
    }
    if (g.kind === 'press') {
      if (g.only) select([g.only]);
      return;
    }
    if (g.kind === 'marquee') {
      setPreview(EMPTY);
      return;
    }
    const label = itemsLabel(page, g.ids);
    if (g.kind === 'resize') {
      const { boxes } = g;
      if (Object.keys(boxes).length > 0) await run(`Resize ${label}`, (p) => resizeChanges(p, boxes));
    } else if (g.copy) {
      const { ids, delta } = g;
      let copies: string[] = [];
      const done = await run(`Duplicate ${label}`, (p) => {
        const copy = copyChanges(p, ids, delta, newId);
        copies = copy.ids;
        return copy.changes;
      });
      if (done) select(copies);
    } else if (g.delta.x !== 0 || g.delta.y !== 0) {
      const moves = Object.fromEntries(g.ids.map((id) => [id, g.delta]));
      await run(`Move ${label}`, (p, picks) => moveChanges(p, picks, moves));
    }
    // Kept until the canvas has the change, so nothing jumps back in between.
    setPreview(EMPTY);
  }, [page, run, select, newId]);

  const cancel = useCallback(() => {
    gesture.current = null;
    setPreview(EMPTY);
  }, []);

  /** What the pointer is over while no button is down, for the hover outline. */
  const over = useCallback((target: EventTarget | null) => {
    const el = target instanceof Element ? target.closest<HTMLElement>('[data-select-id]') : null;
    setHover(el?.dataset.selectId ?? null);
  }, []);

  return { down, move, up, cancel, over, hover, preview, busy: () => gesture.current !== null };
}
