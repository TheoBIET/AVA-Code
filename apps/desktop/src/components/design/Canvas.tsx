import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  type Camera,
  type Point,
  type Rect,
  fitCamera,
  marqueeHits,
  rectFromPoints,
  rectToScreen,
  rectToWorld,
  unionRect,
  wheelZoomFactor,
  zoomAt,
} from '@/lib/design/geometry';
import {
  type Selection,
  clickTarget,
  deeperTarget,
  hoverTarget,
  parentSelection,
  toggled,
} from '@/lib/design/selection';
import type { TokenSet } from '@/lib/design/tokens';
import type { Change, DesignState, Doc, Mode } from '@/lib/design/types';

import { NodeView } from './NodeView';

export type { Selection } from '@/lib/design/selection';

export type CanvasProps = {
  state: DesignState;
  tokens: TokenSet;
  mode: Mode;
  projectId: string;
  /** The page shown; the first one when null. */
  page?: string | null;
  selection: Selection;
  onSelect: (ids: Selection) => void;
  /** The file could not be read as a design: it is shown, selectable, but not edited. */
  readOnly: boolean;
  /** Applies a batch made by hand (moves and resizes, in the next step). */
  apply: (label: string, changes: Change[]) => Promise<boolean>;
};

/** The camera of each design file, kept for the session so coming back shows the same place. */
const cameras = new Map<string, Camera>();

/** How far a press moves before it counts as a drag, in pixels. */
const DRAG_SLOP = 3;
/** Handles' size, in pixels. */
const HANDLE = 7;
/** The eight handles, as fractions of the selection's box: corners and edge middles, clockwise from the top left. */
const HANDLES = [
  [0, 0],
  [0.5, 0],
  [1, 0],
  [1, 0.5],
  [1, 1],
  [0.5, 1],
  [0, 1],
  [0, 0.5],
] as const;

/** What the pointer is doing between its press and its release. */
type Drag =
  | { kind: 'pan'; from: Point; camera: Camera }
  | {
      kind: 'marquee';
      from: Point;
      /** Kept from before when the marquee started with Shift. */
      base: Selection;
      /** The nodes it can select, in world coordinates: the screens, or the children of the screen it started in. */
      candidates: { id: string; rect: Rect }[];
      moved: boolean;
      last: string;
    }
  | { kind: 'press'; from: Point; target: string; moved: boolean };

const sameRects = (a: Record<string, Rect>, b: Record<string, Rect>) => {
  const entries = Object.entries(b);
  if (Object.keys(a).length !== entries.length) return false;
  return entries.every(([k, y]) => {
    const x = a[k];
    return (
      x !== undefined &&
      Math.abs(x.x - y.x) < 0.01 &&
      Math.abs(x.y - y.y) < 0.01 &&
      Math.abs(x.width - y.width) < 0.01 &&
      Math.abs(x.height - y.height) < 0.01
    );
  });
};

/** A screen with children is entered by a click; its empty area starts a marquee instead. */
const isFilledScreen = (doc: Doc, id: string) => {
  const node = doc.nodes[id];
  return !!node && !node.parent && (node.children?.length ?? 0) > 0;
};

/** The screens, each where its `x`/`y` puts it. Memoized: a camera move does not touch them. */
const World = memo(function World({
  doc,
  screens,
  tokens,
  mode,
  projectId,
  file,
}: {
  doc: Doc;
  screens: string[];
  tokens: TokenSet;
  mode: Mode;
  projectId: string;
  file: string;
}) {
  return screens.map((id) => {
    const node = doc.nodes[id];
    if (!node || node.visible === false) return null;
    return (
      <div key={id} className="absolute" style={{ left: node.x ?? 0, top: node.y ?? 0 }}>
        <NodeView doc={doc} id={id} tokens={tokens} mode={mode} projectId={projectId} file={file} />
      </div>
    );
  });
});

/**
 * The design's screens on an infinite surface to pan, zoom and select in. The world layer is the design as real HTML
 * and CSS under one `translate scale` transform; above it an overlay, in the canvas's own pixels, draws the screens'
 * names, the hover outline, the selection with its handles and the marquee, at the same width whatever the zoom.
 */
export function Canvas({ state, tokens, mode, projectId, page = null, selection, onSelect }: CanvasProps) {
  const doc = state.doc;
  const box = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState<Camera>(() => cameras.get(state.file) ?? { x: 0, y: 0, zoom: 1 });
  const cameraRef = useRef(camera);
  const needsFit = useRef(!cameras.has(state.file));
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [rects, setRects] = useState<Record<string, Rect>>({});
  const [hover, setHover] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  // Bumped when something on the canvas changed size (a font arriving, an image loading): measure again.
  const [tick, setTick] = useState(0);
  const drag = useRef<Drag | null>(null);
  // The running scale of a WebKit pinch, between its gesturestart and gestureend.
  const gesture = useRef<number | null>(null);

  const screens = useMemo(() => {
    const shown = doc.pages.find((p) => p.id === page) ?? doc.pages[0];
    return (shown?.children ?? []).filter((id) => doc.nodes[id]);
  }, [doc, page]);

  useLayoutEffect(() => {
    cameraRef.current = camera;
    cameras.set(state.file, camera);
  }, [camera, state.file]);

  /** Where a pointer event is on the canvas, in its pixels. */
  const local = useCallback((e: { clientX: number; clientY: number }): Point => {
    const c = box.current?.getBoundingClientRect();
    return { x: e.clientX - (c?.left ?? 0), y: e.clientY - (c?.top ?? 0) };
  }, []);

  /** A node's box in world coordinates, read from its element; null when it is not drawn or the canvas is hidden. */
  const measure = useCallback((id: string): Rect | null => {
    const container = box.current;
    const el = world.current?.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
    if (!container || !el || container.clientWidth === 0) return null;
    const r = el.getBoundingClientRect();
    const c = container.getBoundingClientRect();
    return rectToWorld({ x: r.left - c.left, y: r.top - c.top, width: r.width, height: r.height }, cameraRef.current);
  }, []);

  // The viewport's size, and whether it is shown at all.
  useLayoutEffect(() => {
    const container = box.current;
    if (!container) return;
    const read = () => setViewport({ width: container.clientWidth, height: container.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Anything drawn changing size (fonts arriving, images loading, a batch) asks for a new measure.
  useEffect(() => {
    const layer = world.current;
    if (!layer) return;
    const bump = () => setTick((t) => t + 1);
    const observer = new ResizeObserver(bump);
    observer.observe(layer);
    for (const el of layer.querySelectorAll('[data-node-id]')) observer.observe(el);
    document.fonts.addEventListener('loadingdone', bump);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', bump);
    };
  }, [doc, tokens, mode, screens]);

  // The boxes the overlay draws, in world coordinates: they stay right while the camera moves.
  const wanted = useMemo(
    () => [...new Set([...screens, ...selection, ...(hover ? [hover] : [])])],
    [screens, selection, hover],
  );
  useLayoutEffect(() => {
    if (viewport.width === 0) return;
    const next: Record<string, Rect> = {};
    for (const id of wanted) {
      const r = measure(id);
      if (r) next[id] = r;
    }
    setRects((prev) => (sameRects(prev, next) ? prev : next));
  }, [wanted, doc, tokens, mode, tick, viewport, measure]);

  const fitTo = useCallback(
    (ids: string[], maxZoom?: number) => {
      const bounds = unionRect(ids.flatMap((id) => measure(id) ?? []));
      if (!bounds || viewport.width === 0) return false;
      setCamera(fitCamera(bounds, viewport, 80, maxZoom));
      return true;
    },
    [measure, viewport],
  );
  const fitAll = useCallback(
    (maxZoom?: number) => {
      if (!fitTo(screens, maxZoom)) setCamera({ x: viewport.width / 2, y: viewport.height / 2, zoom: 1 });
    },
    [fitTo, screens, viewport],
  );

  // A design seen for the first time this session opens with all its screens in view, at 100 % at most.
  useLayoutEffect(() => {
    if (!needsFit.current || viewport.width === 0) return;
    needsFit.current = false;
    fitAll(1);
  }, [viewport, fitAll]);

  // Two-finger scroll pans; a pinch (Ctrl+wheel on macOS) or ⌘-scroll zooms at the pointer. Native listeners: React's
  // wheel handler is passive and cannot keep the page from zooming.
  useEffect(() => {
    const container = box.current;
    if (!container) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // Deltas in lines or pages (some mice) become pixels.
      const unit = [1, 16, container.clientHeight][e.deltaMode] ?? 1;
      if (e.ctrlKey || e.metaKey) {
        if (gesture.current !== null) return;
        const at = local(e);
        const factor = wheelZoomFactor(e.deltaY * unit, e.ctrlKey);
        setCamera((c) => zoomAt(c, at, factor));
      } else {
        setCamera((c) => ({ ...c, x: c.x - e.deltaX * unit, y: c.y - e.deltaY * unit }));
      }
    };
    // WebKit's pinch: gesture events carrying the scale since the gesture began.
    const isGesture = (e: Event): e is Event & { scale: number; clientX: number; clientY: number } =>
      'scale' in e && 'clientX' in e && 'clientY' in e;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gesture.current = 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      if (!isGesture(e)) return;
      const g = e;
      const factor = g.scale / (gesture.current ?? 1);
      gesture.current = g.scale;
      const at = local(g);
      setCamera((c) => zoomAt(c, at, factor));
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      gesture.current = null;
    };
    container.addEventListener('wheel', onWheel, { passive: false });
    container.addEventListener('gesturestart', onGestureStart);
    container.addEventListener('gesturechange', onGestureChange);
    container.addEventListener('gestureend', onGestureEnd);
    return () => {
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('gesturestart', onGestureStart);
      container.removeEventListener('gesturechange', onGestureChange);
      container.removeEventListener('gestureend', onGestureEnd);
    };
  }, [local]);

  /** The node an event landed on, when it is part of the design. */
  const hitOf = (target: EventTarget | null): string | null => {
    const el = target instanceof Element ? target.closest('[data-node-id]') : null;
    return el && world.current?.contains(el) ? el.getAttribute('data-node-id') : null;
  };

  const select = (next: Selection) => {
    if (next.length !== selection.length || next.some((id, i) => id !== selection[i])) onSelect(next);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const container = box.current;
    if (!container) return;
    container.focus({ preventScroll: true });
    const at = local(e);
    if (e.button === 1 || (e.button === 0 && space)) {
      e.preventDefault();
      drag.current = { kind: 'pan', from: at, camera };
      setPanning(true);
      container.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    const hit = hitOf(e.target);
    if (hit && !isFilledScreen(doc, hit)) {
      const target = e.metaKey ? hit : clickTarget(doc, hit, selection);
      if (e.shiftKey) select(toggled(selection, target));
      else if (!selection.includes(target)) select([target]);
      drag.current = { kind: 'press', from: at, target, moved: false };
      container.setPointerCapture(e.pointerId);
      return;
    }
    // The empty canvas, or a screen's empty area: a marquee among the screens, or among that screen's children.
    const ids = hit ? (doc.nodes[hit]?.children ?? []) : screens;
    const candidates = ids.flatMap((id) => {
      const rect = measure(id);
      return rect ? [{ id, rect }] : [];
    });
    drag.current = {
      kind: 'marquee',
      from: at,
      base: e.shiftKey ? selection : [],
      candidates,
      moved: false,
      last: '',
    };
    container.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const at = local(e);
    if (!d) {
      // A screen's name outlines the screen; a node, what a click on it would select.
      const label = e.target instanceof Element ? e.target.closest('[data-screen-label]') : null;
      const hit = hitOf(e.target);
      if (label) setHover(label.getAttribute('data-screen-label'));
      else setHover(hit ? hoverTarget(doc, hit, selection, e.metaKey) : null);
      return;
    }
    if (d.kind === 'pan') {
      setCamera({ ...d.camera, x: d.camera.x + at.x - d.from.x, y: d.camera.y + at.y - d.from.y });
      return;
    }
    if (!d.moved && Math.hypot(at.x - d.from.x, at.y - d.from.y) < DRAG_SLOP) return;
    d.moved = true;
    if (d.kind === 'marquee') {
      const area = rectFromPoints(d.from, at);
      setMarquee(area);
      setHover(null);
      const hits = marqueeHits(rectToWorld(area, camera), d.candidates);
      const next = [...d.base, ...hits.filter((id) => !d.base.includes(id))];
      const key = next.join('\n');
      if (key !== d.last) {
        d.last = key;
        select(next);
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (box.current?.hasPointerCapture(e.pointerId)) box.current.releasePointerCapture(e.pointerId);
    if (!d) return;
    if (d.kind === 'pan') setPanning(false);
    else if (d.kind === 'marquee') {
      setMarquee(null);
      // A click without a drag on the empty canvas clears the selection.
      if (!d.moved && !e.shiftKey) select([]);
    } else if (!d.moved && !e.shiftKey && selection.length > 1) {
      // A click on one node of a group selection keeps only that one.
      select([d.target]);
    }
  };

  const onPointerCancel = () => {
    drag.current = null;
    setMarquee(null);
    setPanning(false);
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // The press captured the pointer, so the event's target is the canvas: find the node under the pointer instead.
    const hit = hitOf(document.elementFromPoint(e.clientX, e.clientY));
    if (!hit || isFilledScreen(doc, hit)) return;
    select([deeperTarget(doc, hit, selection)]);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) setSpace(true);
      return;
    }
    if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.code === 'Digit1') fitAll();
      else if (e.code === 'Digit2') {
        if (selection.length > 0) fitTo(selection);
      } else if (e.code === 'Digit0') {
        const centre = { x: viewport.width / 2, y: viewport.height / 2 };
        setCamera((c) => zoomAt(c, centre, 1 / c.zoom));
      } else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === 'Escape' && selection.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setHover(null);
      select(parentSelection(doc, selection));
    }
  };

  const selectScreen = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    box.current?.focus({ preventScroll: true });
    select(e.shiftKey ? toggled(selection, id) : [id]);
  };

  const shown = (id: string) => {
    const r = rects[id];
    return r ? rectToScreen(r, camera) : null;
  };
  const boxes = selection.flatMap((id) => shown(id) ?? []);
  const bounds = unionRect(boxes);
  const hovered = hover && !selection.includes(hover) ? shown(hover) : null;
  let cursor = '';
  if (panning) cursor = 'cursor-grabbing';
  else if (space) cursor = 'cursor-grab';

  return (
    <div
      ref={box}
      tabIndex={0}
      aria-label="Design canvas"
      className={`relative min-h-0 min-w-0 flex-1 touch-none overflow-hidden rounded-plate bg-window shadow-[inset_0_0_0_1px_var(--color-border)] outline-none select-none ${
        cursor
      }`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerLeave={() => setHover(null)}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => e.code === 'Space' && setSpace(false)}
      onBlur={() => setSpace(false)}
    >
      {/* Neutral defaults, so a node without a font or a colour looks as it will in the exported code, not like AVA. */}
      <div
        ref={world}
        className="absolute top-0 left-0 origin-top-left"
        style={{
          transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`,
          color: '#000',
          fontFamily: 'system-ui',
          fontSize: 16,
          lineHeight: 'normal',
          fontWeight: 400,
          letterSpacing: 'normal',
          pointerEvents: space || panning ? 'none' : undefined,
        }}
      >
        <World doc={doc} screens={screens} tokens={tokens} mode={mode} projectId={projectId} file={state.relative} />
      </div>

      <div className="pointer-events-none absolute inset-0">
        {screens.map((id) => {
          const r = shown(id);
          if (!r) return null;
          const picked = selection.includes(id);
          return (
            <div
              key={id}
              className={`pointer-events-auto absolute truncate text-[11px] leading-4 ${
                picked ? 'text-accent-text' : 'text-muted hover:text-foreground'
              }`}
              style={{ left: r.x, top: r.y - 20, maxWidth: Math.max(r.width, 24) }}
              data-screen-label={id}
              onPointerDown={(e) => selectScreen(e, id)}
            >
              {doc.nodes[id]?.name || 'Screen'}
            </div>
          );
        })}
        {hovered && (
          <div
            className="absolute border border-accent"
            style={{ left: hovered.x, top: hovered.y, width: hovered.width, height: hovered.height }}
          />
        )}
        {boxes.length > 1 &&
          boxes.map((r, i) => (
            <div
              key={i}
              className="absolute border border-accent"
              style={{ left: r.x, top: r.y, width: r.width, height: r.height }}
            />
          ))}
        {bounds && (
          <div
            className="absolute border-[1.5px] border-accent"
            style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
          />
        )}
        {bounds &&
          HANDLES.map(([fx, fy]) => (
            <span
              key={`${fx}-${fy}`}
              className="absolute border border-accent bg-white"
              style={{
                width: HANDLE,
                height: HANDLE,
                left: bounds.x + bounds.width * fx - HANDLE / 2,
                top: bounds.y + bounds.height * fy - HANDLE / 2,
              }}
            />
          ))}
        {marquee && (
          <div
            className="absolute border border-accent bg-accent/8"
            style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }}
          />
        )}
      </div>

      <div className="num pointer-events-none absolute right-2 bottom-2 rounded-chip bg-panel px-1.5 py-0.5 text-[11px] text-muted shadow-[inset_0_0_0_1px_var(--color-border)]">
        {Math.round(camera.zoom * 100)}%
      </div>
    </div>
  );
}
