import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';

import {
  type InsertKind,
  type Place,
  flowsIn,
  insertNode,
  isFlex,
  isLocked,
  missing,
  moveInto,
  placeAt,
  topMost,
} from '@/lib/design/edits';
import {
  type Camera,
  type Distance,
  type Guide,
  type Handle,
  type Point,
  type Rect,
  distances,
  rectFromPoints,
  reorderIndex,
  resizeRect,
  screenToWorld,
  snap,
} from '@/lib/design/geometry';
import { chainOf } from '@/lib/design/selection';
import type { Change, DesignState, Doc, Layout, Node } from '@/lib/design/types';
import { notify } from '@/lib/notify';

/** How close an edge snaps to another, in canvas pixels (6 world units at 100 %). */
const SNAP = 6;
/** How far a press moves before a drawing tool draws instead of clicking, in pixels. */
const DRAW_SLOP = 3;

/** Where a move drops what it carries, worked out at each pointer move. */
type MovePlan =
  /** Into the flex frame `parent`, at `slot` among its children as they are now. */
  | { kind: 'insert'; parent: string; slot: number }
  /** At a position, shifted by `dx`/`dy` (world): in the frame `parent`, or on the canvas when null. */
  | { kind: 'free'; parent: string | null; dx: number; dy: number }
  /** Over a locked frame: nothing happens. */
  | { kind: 'blocked' };

export type MoveDrag = {
  kind: 'move';
  /** Where the press was, in canvas pixels. */
  from: Point;
  ids: string[];
  /** The node pressed: it decides between reordering and placing. */
  primary: string;
  /** The moved nodes' boxes when the drag began, in world coordinates, and their union. */
  starts: Map<string, Rect>;
  union: Rect;
  els: HTMLElement[];
  plan: MovePlan | null;
};

export type ResizeDrag = {
  kind: 'resize';
  id: string;
  handle: Handle;
  start: Rect;
  el: HTMLElement;
  /** Placed by `x`/`y` (a screen or an absolute node), so a top or left handle moves it too. */
  free: boolean;
  rect: Rect;
};

export type DrawDrag = {
  kind: 'draw';
  insert: InsertKind;
  props: Partial<Node>;
  from: Point;
  /** The press point in world coordinates. */
  origin: Point;
  /** The frame under the press, which receives the node; null for the canvas. */
  parent: string | null;
  rect: Rect | null;
};

export type EditDrag = MoveDrag | ResizeDrag | DrawDrag;

/** What the overlay draws for a drag in progress, in world coordinates. */
export type DragView = {
  /** How far the selection's box has moved. */
  delta?: Point;
  /** The resized or drawn box, with its size written below it. */
  box?: Rect;
  /** The frame a move drops into. */
  target?: Rect;
  /** Where a move lands among a flex frame's children. */
  line?: { x1: number; y1: number; x2: number; y2: number };
  guides: Guide[];
  distances: Distance[];
};

type Context = {
  doc: Doc;
  state: DesignState;
  screens: string[];
  selection: string[];
  readOnly: boolean;
  world: RefObject<HTMLDivElement | null>;
  camera: RefObject<Camera>;
  measure: (id: string) => Rect | null;
  apply: (label: string, changes: Change[]) => Promise<boolean>;
};

/** A transform the drag put on an element, and what to put back. */
type Preview = { el: HTMLElement; transform: string; origin: string };

const offset = (r: Rect, d: Point): Rect => ({ ...r, x: r.x + d.x, y: r.y + d.y });
const inside = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/** The line showing where a node lands among a flex frame's children (`rects`, in order), at `slot`. */
function insertionLine(frame: Rect, layout: Layout | undefined, rects: Rect[], slot: number, row: boolean) {
  const [pt, pr, pb, pl] = layout?.padding ?? [0, 0, 0, 0];
  const gap = layout?.gap ?? 0;
  const prev = rects[slot - 1];
  const next = rects[slot];
  if (row) {
    let x = frame.x + pl;
    if (prev && next) x = (prev.x + prev.width + next.x) / 2;
    else if (prev) x = prev.x + prev.width + gap / 2;
    else if (next) x = next.x - gap / 2;
    return { x1: x, y1: frame.y + pt, x2: x, y2: frame.y + frame.height - pb };
  }
  let y = frame.y + pt;
  if (prev && next) y = (prev.y + prev.height + next.y) / 2;
  else if (prev) y = prev.y + prev.height + gap / 2;
  else if (next) y = next.y - gap / 2;
  return { x1: frame.x + pl, y1: y, x2: frame.x + frame.width - pr, y2: y };
}

const restore = (previews: Preview[]) => {
  for (const p of previews) {
    p.el.style.transform = p.transform;
    p.el.style.transformOrigin = p.origin;
  }
};

/**
 * The canvas's editing drags: moving the selection (reordering in a flex frame, dropping into another frame, placing
 * with smart guides), resizing with a handle, and drawing a new node. While a drag lasts only a CSS transform on the
 * dragged elements changes; its release sends one batch. The transforms come off once the backend's answer is drawn,
 * or at once when it refuses (its toast says why).
 */
export function useCanvasDrag(ctx: Context) {
  const latest = useRef(ctx);
  latest.current = ctx;
  const [view, setView] = useState<DragView | null>(null);
  // Transforms of finished drags, taken off once the new state is drawn.
  const pending = useRef<Preview[]>([]);

  useLayoutEffect(() => {
    restore(pending.current);
    pending.current = [];
  }, [ctx.state]);

  const elementOf = useCallback(
    (id: string) => latest.current.world.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`),
    [],
  );

  /** The world point where a frame's absolutely placed children start: its box inside its border. */
  const originOf = useCallback(
    (id: string): Point => {
      const r = latest.current.measure(id);
      const el = elementOf(id);
      return { x: (r?.x ?? 0) + (el?.clientLeft ?? 0), y: (r?.y ?? 0) + (el?.clientTop ?? 0) };
    },
    [elementOf],
  );

  /**
   * The deepest frame under a point of the window that is not one of `dragged` nor inside them; null for the empty
   * canvas, `'locked'` when that frame is locked. Read from the elements under the point, not an event's target: the
   * canvas has captured the pointer.
   */
  const frameUnder = useCallback((client: Point, dragged: string[]): string | null | 'locked' => {
    const { world, doc } = latest.current;
    const layer = world.current;
    if (!layer) return null;
    for (const el of document.elementsFromPoint(client.x, client.y)) {
      if (!layer.contains(el)) continue;
      const id = el.closest('[data-node-id]')?.getAttribute('data-node-id');
      if (!id || !doc.nodes[id]) continue;
      const chain = chainOf(doc, id);
      if (dragged.some((d) => chain.includes(d))) continue;
      for (let i = chain.length - 1; i >= 0; i--) {
        const node = doc.nodes[chain[i] ?? ''];
        if (node?.type === 'frame') return isLocked(doc, node.id) ? 'locked' : node.id;
      }
      return null;
    }
    return null;
  }, []);

  /**
   * Over a frame that sits in a flex frame, the middle third (along the parent's direction) drops into it and its outer
   * thirds beside it, in the parent: rows of a list reorder instead of swallowing each other.
   */
  const besideOrInto = (target: string, pointer: Point): string => {
    const { doc, measure } = latest.current;
    let at = target;
    for (let depth = 0; depth < 64; depth++) {
      const node = doc.nodes[at];
      const parentId = node?.parent;
      const parent = parentId ? doc.nodes[parentId] : undefined;
      const rect = measure(at);
      if (!node || !parentId || !parent || !isFlex(parent) || node.absolute || isLocked(doc, parentId) || !rect) break;
      const row = parent.layout?.direction === 'row';
      const start = row ? rect.x : rect.y;
      const size = row ? rect.width : rect.height;
      const p = row ? pointer.x : pointer.y;
      if (p > start + size / 3 && p < start + size - size / 3) break;
      at = parentId;
    }
    return at;
  };

  const startMove = useCallback(
    (primary: string, from: Point): MoveDrag | null => {
      const { doc, selection, readOnly, measure } = latest.current;
      if (readOnly) return null;
      const ids = topMost(doc, selection.includes(primary) ? selection : [primary]);
      if (ids.length === 0 || ids.some((id) => isLocked(doc, id))) return null;
      const starts = new Map<string, Rect>();
      const els: HTMLElement[] = [];
      for (const id of ids) {
        const rect = measure(id);
        const el = elementOf(id);
        if (!rect || !el) return null;
        starts.set(id, rect);
        els.push(el);
      }
      const union = [...starts.values()].reduce((a, r) => {
        const x = Math.min(a.x, r.x);
        const y = Math.min(a.y, r.y);
        return {
          x,
          y,
          width: Math.max(a.x + a.width, r.x + r.width) - x,
          height: Math.max(a.y + a.height, r.y + r.height) - y,
        };
      });
      return { kind: 'move', from, ids, primary, starts, union, els, plan: null };
    },
    [elementOf],
  );

  const startResize = useCallback(
    (id: string, handle: Handle): ResizeDrag | null => {
      const { doc, readOnly, measure } = latest.current;
      const node = doc.nodes[id];
      const start = measure(id);
      const el = elementOf(id);
      if (readOnly || !node || !start || !el || isLocked(doc, id)) return null;
      return { kind: 'resize', id, handle, start, el, free: !node.parent || !!node.absolute, rect: start };
    },
    [elementOf],
  );

  const startDraw = useCallback(
    (insert: InsertKind, props: Partial<Node>, from: Point, client: Point): DrawDrag | null => {
      const { readOnly, camera } = latest.current;
      if (readOnly) return null;
      const found = frameUnder(client, []);
      const origin = screenToWorld(from, camera.current);
      return { kind: 'draw', insert, props, from, origin, parent: found === 'locked' ? null : found, rect: null };
    },
    [frameUnder],
  );

  /** The transform preview of a drag, remembered so it can be taken off. */
  const previews = useRef(new Map<HTMLElement, Preview>());
  const preview = (el: HTMLElement, transform: string, origin = '') => {
    if (!previews.current.has(el)) {
      previews.current.set(el, { el, transform: el.style.transform, origin: el.style.transformOrigin });
    }
    el.style.transform = transform;
    el.style.transformOrigin = origin;
  };
  const takePreviews = () => {
    const out = [...previews.current.values()];
    previews.current.clear();
    return out;
  };

  const updateMove = (d: MoveDrag, at: Point, client: Point) => {
    const { doc, camera, measure, screens } = latest.current;
    const zoom = camera.current.zoom;
    const raw = { x: (at.x - d.from.x) / zoom, y: (at.y - d.from.y) / zoom };
    const primary = doc.nodes[d.primary];
    if (!primary) return;
    let target = frameUnder(client, d.ids);
    // A screen stays on the canvas unless it is dropped wholly inside a frame.
    if (!primary.parent && typeof target === 'string') {
      const frame = measure(target);
      if (!frame || !inside(frame, offset(d.union, raw))) target = null;
    } else if (typeof target === 'string') {
      target = besideOrInto(target, screenToWorld(at, camera.current));
    }
    const move = (delta: Point) => {
      for (const el of d.els) preview(el, `translate(${delta.x}px, ${delta.y}px)`);
    };
    if (target === 'locked') {
      d.plan = { kind: 'blocked' };
      move(raw);
      setView({ delta: raw, guides: [], distances: [] });
      return;
    }
    const parent = target ? doc.nodes[target] : undefined;
    // An absolute node moving inside its own frame stays absolute there.
    const stays = !!primary.absolute && primary.parent === target;
    if (target && parent && isFlex(parent) && !stays) {
      const kids = (parent.children ?? []).flatMap((id) => {
        const n = doc.nodes[id];
        if (!n || d.ids.includes(id) || n.visible === false || n.absolute) return [];
        const rect = measure(id);
        return rect ? [{ id, rect }] : [];
      });
      const row = parent.layout?.direction === 'row';
      const pointer = screenToWorld(at, camera.current);
      const index = reorderIndex(
        kids.map((k) => k.rect),
        row ? 'row' : 'column',
        pointer,
      );
      const anchor = kids[index]?.id;
      const slot = anchor ? (parent.children ?? []).indexOf(anchor) : (parent.children ?? []).length;
      d.plan = { kind: 'insert', parent: target, slot };
      const frame = measure(target);
      move(raw);
      setView({
        delta: raw,
        target: frame ?? undefined,
        line: frame
          ? insertionLine(
              frame,
              parent.layout,
              kids.map((k) => k.rect),
              index,
              row,
            )
          : undefined,
        guides: [],
        distances: [],
      });
      return;
    }
    // Placing freely: smart guides against the siblings there (the other screens on the canvas) and the frame.
    const container = target ? measure(target) : null;
    const siblings = (target ? (parent?.children ?? []) : screens).filter(
      (id) => !d.ids.includes(id) && doc.nodes[id]?.visible !== false,
    );
    const others = siblings.flatMap((id) => measure(id) ?? []);
    const s = snap(offset(d.union, raw), container ? [...others, container] : others, SNAP / zoom);
    const delta = { x: raw.x + s.dx, y: raw.y + s.dy };
    d.plan = { kind: 'free', parent: target, dx: delta.x, dy: delta.y };
    move(delta);
    setView({
      delta,
      target: target && target !== (primary.parent ?? null) ? (container ?? undefined) : undefined,
      guides: s.guides,
      distances: distances(offset(d.union, delta), others, container),
    });
  };

  const updateResize = (d: ResizeDrag, at: Point, keepRatio: boolean) => {
    const { camera, doc } = latest.current;
    const pointer = screenToWorld(at, camera.current);
    const square = doc.nodes[d.id]?.type === 'icon';
    const r = resizeRect(d.start, d.handle, pointer, keepRatio || square);
    const rect = {
      x: d.free ? Math.round(r.x) : d.start.x,
      y: d.free ? Math.round(r.y) : d.start.y,
      width: Math.max(1, Math.round(r.width)),
      height: Math.max(1, Math.round(r.height)),
    };
    d.rect = rect;
    const sx = rect.width / Math.max(1, d.start.width);
    const sy = rect.height / Math.max(1, d.start.height);
    preview(d.el, `translate(${rect.x - d.start.x}px, ${rect.y - d.start.y}px) scale(${sx}, ${sy})`, '0 0');
    setView({ box: rect, guides: [], distances: [] });
  };

  const updateDraw = (d: DrawDrag, at: Point) => {
    const { camera } = latest.current;
    if (!d.rect && Math.hypot(at.x - d.from.x, at.y - d.from.y) < DRAW_SLOP) return;
    d.rect = rectFromPoints(d.origin, screenToWorld(at, camera.current));
    setView({ box: d.rect, guides: [], distances: [] });
  };

  /** Follows the pointer: `at` in canvas pixels, `client` in the window's. */
  const update = (d: EditDrag, at: Point, client: Point, shift: boolean) => {
    if (d.kind === 'move') updateMove(d, at, client);
    else if (d.kind === 'resize') updateResize(d, at, shift);
    else updateDraw(d, at);
  };

  /** Sends a drag's batch; the transforms come off when its state arrives, or now when nothing is sent or it fails. */
  const send = async (label: string, changes: Change[]): Promise<boolean> => {
    const shown = takePreviews();
    setView(null);
    if (changes.length === 0) {
      restore(shown);
      return false;
    }
    pending.current.push(...shown);
    const ok = await latest.current.apply(label, changes);
    if (!ok) {
      restore(shown);
      pending.current = pending.current.filter((p) => !shown.includes(p));
    }
    return ok;
  };

  const finishMove = (d: MoveDrag) => {
    const { doc } = latest.current;
    const plan = d.plan;
    const changes: Change[] = [];
    if (plan?.kind === 'insert') changes.push(...moveInto(doc, d.ids, plan.parent, plan.slot));
    else if (plan?.kind === 'free') {
      const origin = plan.parent ? originOf(plan.parent) : { x: 0, y: 0 };
      for (const id of d.ids) {
        const node = doc.nodes[id];
        const start = d.starts.get(id);
        if (!node || !start) continue;
        // In the same place system as before, its own x/y shift; elsewhere, its box relative to the new parent.
        const same = (node.parent ?? null) === plan.parent && (!node.parent || !!node.absolute);
        const x = same ? (node.x ?? 0) + plan.dx : start.x + plan.dx - origin.x;
        const y = same ? (node.y ?? 0) + plan.dy : start.y + plan.dy - origin.y;
        changes.push(...placeAt(doc, id, plan.parent, x, y));
      }
    }
    return send(d.ids.length > 1 ? 'Move layers' : 'Move', changes);
  };

  const finishResize = (d: ResizeDrag) => {
    const { doc } = latest.current;
    const node = doc.nodes[d.id];
    if (!node) return send('Resize', []);
    const r = d.rect;
    const icon = node.type === 'icon';
    const horizontal = icon || d.handle.x !== 0.5 || Math.abs(r.width - d.start.width) >= 0.5;
    const vertical = icon || d.handle.y !== 0.5 || Math.abs(r.height - d.start.height) >= 0.5;
    const changes: Change[] = [];
    const size = icon ? Math.max(r.width, r.height) : 0;
    if (horizontal) changes.push({ op: 'set', id: d.id, attr: 'width', value: icon ? size : r.width });
    if (vertical) changes.push({ op: 'set', id: d.id, attr: 'height', value: icon ? size : r.height });
    // A child's dragged axes become fixed (a screen's size always is).
    if (node.parent) {
      const sizing = { ...node.sizing };
      if (horizontal) sizing.h = 'fixed';
      if (vertical) sizing.v = 'fixed';
      if ((node.sizing?.h ?? 'fixed') !== sizing.h || (node.sizing?.v ?? 'fixed') !== sizing.v)
        changes.push({ op: 'set', id: d.id, attr: 'sizing', value: sizing });
    }
    if (d.free && r.x !== d.start.x)
      changes.push({ op: 'set', id: d.id, attr: 'x', value: Math.round((node.x ?? 0) + r.x - d.start.x) });
    if (d.free && r.y !== d.start.y)
      changes.push({ op: 'set', id: d.id, attr: 'y', value: Math.round((node.y ?? 0) + r.y - d.start.y) });
    const unchanged =
      r.width === d.start.width && r.height === d.start.height && r.x === d.start.x && r.y === d.start.y;
    return send('Resize', unchanged ? [] : changes);
  };

  /** Inserts the drawn node; resolves to its id once the backend took it, else null. */
  const finishDraw = async (d: DrawDrag): Promise<string | null> => {
    const { doc } = latest.current;
    const props: Partial<Node> = { ...d.props };
    const drawn = d.rect;
    if (drawn) {
      const width = Math.max(1, Math.round(drawn.width));
      const height = Math.max(1, Math.round(drawn.height));
      if (d.insert === 'text') {
        props.width = width;
        props.sizing = { h: 'fixed', v: 'hug' };
      } else if (d.insert === 'icon') {
        props.width = Math.max(width, height);
        props.height = props.width;
      } else {
        props.width = width;
        props.height = height;
      }
    }
    const at = drawn ?? d.origin;
    const parent = d.parent ? doc.nodes[d.parent] : undefined;
    let place: Place;
    if (!d.parent || !parent) place = { parent: null, x: Math.round(at.x), y: Math.round(at.y) };
    else if (isFlex(parent)) place = { parent: d.parent };
    else {
      const o = originOf(d.parent);
      place = { parent: d.parent, x: Math.round(at.x - o.x), y: Math.round(at.y - o.y) };
    }
    const changes = insertNode(doc, d.insert, place, props);
    const first = changes[0];
    const ok = await send(`Insert ${d.insert}`, changes);
    return ok && first?.op === 'add' ? first.node.id : null;
  };

  /** Drops a drag without a batch. */
  const cancel = () => {
    restore(takePreviews());
    setView(null);
  };

  /** Ends a drag with its batch. A draw resolves to the new node's id (null when refused). */
  const finish = (d: EditDrag): Promise<boolean | string | null> => {
    // An agent may have removed what the drag holds (or where it drops) while it lasted: say so, change nothing.
    const { doc } = latest.current;
    let held: (string | null | undefined)[];
    if (d.kind === 'move') {
      const plan = d.plan;
      held = [...d.ids, plan && plan.kind !== 'blocked' ? plan.parent : null];
    } else if (d.kind === 'resize') held = [d.id];
    else held = [d.parent];
    if (missing(doc, held)) {
      cancel();
      notify.info('The layer was removed while you were dragging', 'Someone else changed the design meanwhile.');
      return Promise.resolve(null);
    }
    if (d.kind === 'move') return finishMove(d);
    if (d.kind === 'resize') return finishResize(d);
    return finishDraw(d);
  };

  return { view, startMove, startResize, startDraw, update, finish, cancel, flowsIn };
}
