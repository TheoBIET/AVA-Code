import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/lib/api';
import { isTextField } from '@/lib/commands';
import { FLASH_MS, authorColor, useTouched } from '@/lib/design/activity';
import {
  NEW_SCREEN,
  type Preset,
  addedRoots,
  flowsIn,
  isLocked,
  newScreen,
  placeAt,
  removeNodes,
  reorderBy,
  topMost,
} from '@/lib/design/edits';
import {
  type Camera,
  type Handle,
  type Point,
  type Rect,
  fitCamera,
  intersects,
  marqueeHits,
  rectFromPoints,
  rectToScreen,
  rectToWorld,
  unionRect,
  wheelZoomFactor,
  worldToScreen,
  zoomAt,
} from '@/lib/design/geometry';
import {
  type Selection,
  clickTarget,
  deeperTarget,
  hoverTarget,
  chainOf,
  parentSelection,
  toggled,
} from '@/lib/design/selection';
import type { TokenSet } from '@/lib/design/tokens';
import type { Change, DesignState, Doc, Mode, Node } from '@/lib/design/types';
import { notify } from '@/lib/notify';

import { NodeView } from './NodeView';
import { type Tool, Toolbar } from './Toolbar';
import { type EditDrag, useCanvasDrag } from './useCanvasDrag';
import { useTextEdit } from './useTextEdit';

export type { Selection } from '@/lib/design/selection';

export type CanvasProps = {
  state: DesignState;
  tokens: TokenSet;
  mode: Mode;
  projectId: string;
  /** The page shown; the first one when null. */
  page?: string | null;
  /** Brings a screen into view when `n` changes (the screens list asks for it). */
  focus?: { id: string; n: number } | null;
  /** Asks to bring a screen into view (the chip of an agent drawing off-screen). */
  onShow?: (id: string) => void;
  selection: Selection;
  onSelect: (ids: Selection) => void;
  /** The file could not be read as a design: it is shown, selectable, but not edited. */
  readOnly: boolean;
  /** Applies a batch made by hand; false when the backend refused it (it has said why). */
  apply: (label: string, changes: Change[]) => Promise<boolean>;
};

/** The camera of each design file, kept for the session so coming back shows the same place. */
const cameras = new Map<string, Camera>();

/** How far a press moves before it counts as a drag, in pixels. */
const DRAG_SLOP = 3;
/** Handles' size, in pixels. */
const HANDLE = 7;
/** The eight handles, clockwise from the top left corner, with their cursors. */
const HANDLES: { at: Handle; cursor: string }[] = [
  { at: { x: 0, y: 0 }, cursor: 'nwse-resize' },
  { at: { x: 0.5, y: 0 }, cursor: 'ns-resize' },
  { at: { x: 1, y: 0 }, cursor: 'nesw-resize' },
  { at: { x: 1, y: 0.5 }, cursor: 'ew-resize' },
  { at: { x: 1, y: 1 }, cursor: 'nwse-resize' },
  { at: { x: 0.5, y: 1 }, cursor: 'ns-resize' },
  { at: { x: 0, y: 1 }, cursor: 'nesw-resize' },
  { at: { x: 0, y: 0.5 }, cursor: 'ew-resize' },
];

/** The tools' keys, by the character typed (so they follow the keyboard's layout). */
const TOOL_KEYS: Record<string, Tool> = {
  v: 'select',
  f: 'frame',
  r: 'rect',
  o: 'ellipse',
  t: 'text',
  i: 'image',
  k: 'icon',
};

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
  | { kind: 'press'; from: Point; target: string; moved: boolean }
  | EditDrag;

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
 * The design's screens on an infinite surface to pan, zoom, select and edit by hand in. The world layer is the design
 * as real HTML and CSS under one `translate scale` transform; above it an overlay, in the canvas's own pixels, draws
 * the screens' names, the hover outline, the selection with its handles, the marquee and the guides of a drag, at the
 * same width whatever the zoom. A floating toolbar holds the insert tools. Every edit is one batch sent to `apply`.
 */
export function Canvas({
  state,
  tokens,
  mode,
  projectId,
  page = null,
  focus = null,
  onShow,
  selection,
  onSelect,
  readOnly,
  apply,
}: CanvasProps) {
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
  const [tool, setTool] = useState<Tool>('select');
  // What the image and icon tools insert: the picked file's `src`, the picked icon.
  const [toolProps, setToolProps] = useState<Partial<Node>>({});
  const [iconOpen, setIconOpen] = useState(false);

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
  // The nodes an agent touched lately: outlined for a moment, never moving the camera.
  const touched = useTouched(state.file);
  const touchedIds = useMemo(() => [...touched.keys()].filter((id) => doc.nodes[id]), [touched, doc]);
  const wanted = useMemo(
    () => [...new Set([...screens, ...selection, ...touchedIds, ...(hover ? [hover] : [])])],
    [screens, selection, touchedIds, hover],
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

  // A screen picked in the list comes into view.
  const focused = useRef(focus?.n ?? 0);
  useLayoutEffect(() => {
    if (!focus || focus.n === focused.current || viewport.width === 0) return;
    focused.current = focus.n;
    fitTo([focus.id], 1);
  }, [focus, fitTo, viewport]);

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

  const edit = useCanvasDrag({ doc, state, screens, selection, readOnly, world, camera: cameraRef, measure, apply });
  const text = useTextEdit({ world, box, doc, readOnly, apply });
  const startText = useRef(text.start);
  startText.current = text.start;
  // A text inserted by the text tool opens for typing once it is drawn.
  const editSoon = useRef<string | null>(null);
  // The revision whose new screen was brought into view.
  const revealed = useRef(-1);

  useLayoutEffect(() => {
    const id = editSoon.current;
    if (id && startText.current(id)) editSoon.current = null;
    // A screen added by hand comes into view, at the current zoom or less.
    const added = state.touched[0];
    if (state.author === 'you' && state.label === NEW_SCREEN && added && revealed.current !== state.revision) {
      revealed.current = state.revision;
      const rect = measure(added);
      const view = { x: 0, y: 0, width: viewport.width, height: viewport.height };
      if (rect && viewport.width > 0 && !intersects(rectToScreen(rect, cameraRef.current), view))
        setCamera(fitCamera(rect, viewport, 80, cameraRef.current.zoom));
    }
  }, [state, measure, viewport]);

  /** The node an event landed on, when it is part of the design. */
  const hitOf = (target: EventTarget | null): string | null => {
    const el = target instanceof Element ? target.closest('[data-node-id]') : null;
    return el && world.current?.contains(el) ? el.getAttribute('data-node-id') : null;
  };

  const select = (next: Selection) => {
    if (next.length !== selection.length || next.some((id, i) => id !== selection[i])) onSelect(next);
  };

  const focusCanvas = () => box.current?.focus({ preventScroll: true });

  /** Asks for an image file, copies it into the design's assets, and arms the image tool with it. */
  const pickImage = async () => {
    if (readOnly) return;
    try {
      const path = await api.designPickImage(projectId);
      if (!path) return;
      const src = await api.designAddAsset(projectId, state.relative, path);
      setToolProps({ src, name: path.split(/[\\/]/).pop() ?? 'Image' });
      setTool('image');
      focusCanvas();
    } catch (e) {
      if ('__TAURI_INTERNALS__' in window) notify.error('Could not add the image', e);
      else notify.info('Adding images works in the desktop app');
    }
  };

  const chooseTool = (next: Tool) => {
    setIconOpen(false);
    if (next !== 'select' && readOnly) return;
    if (next === 'image') void pickImage();
    else if (next === 'icon') setIconOpen(true);
    else {
      setTool(next);
      setToolProps({});
    }
  };

  const addScreen = async (preset: Preset) => {
    if (readOnly) return;
    const changes = newScreen(doc, preset);
    if (await apply(NEW_SCREEN, changes)) onSelect(addedRoots(changes));
  };

  /** ⌫: removes the selection, locked layers aside. */
  const removeSelection = async () => {
    const ids = selection.filter((id) => !isLocked(doc, id));
    const changes = removeNodes(doc, ids);
    if (changes.length > 0 && (await apply(ids.length > 1 ? 'Delete layers' : 'Delete', changes))) select([]);
  };

  /** Arrows: a nudge of the layers placed by x/y, or a step among its siblings for a single flex child. */
  const arrow = (key: string, big: boolean) => {
    const ids = topMost(doc, selection).filter((id) => !isLocked(doc, id));
    const first = ids[0];
    if (!first) return;
    const earlier = key === 'ArrowUp' || key === 'ArrowLeft';
    if (ids.length === 1 && flowsIn(doc, first)) {
      const changes = reorderBy(doc, first, earlier ? -1 : 1);
      if (changes.length > 0) void apply('Reorder', changes);
      return;
    }
    const step = big ? 10 : 1;
    const towards: Record<string, Point> = {
      ArrowLeft: { x: -step, y: 0 },
      ArrowRight: { x: step, y: 0 },
      ArrowUp: { x: 0, y: -step },
      ArrowDown: { x: 0, y: step },
    };
    const { x: dx, y: dy } = towards[key] ?? { x: 0, y: 0 };
    const changes = ids.flatMap((id) => {
      const node = doc.nodes[id];
      if (!node || (node.parent && !node.absolute)) return [];
      return placeAt(doc, id, node.parent ?? null, (node.x ?? 0) + dx, (node.y ?? 0) + dy);
    });
    if (changes.length > 0) void apply('Nudge', changes);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // A press in the text being edited places the caret.
    if (text.owns(e.target)) return;
    const container = box.current;
    if (!container) return;
    container.focus({ preventScroll: true });
    // Text selected elsewhere (the code panel, say) would keep ⌘C for itself: a press on the canvas lets it go.
    window.getSelection()?.removeAllRanges();
    setIconOpen(false);
    const at = local(e);
    if (e.button === 1 || (e.button === 0 && space)) {
      e.preventDefault();
      drag.current = { kind: 'pan', from: at, camera };
      setPanning(true);
      container.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    if (tool !== 'select') {
      const d = edit.startDraw(tool, toolProps, at, { x: e.clientX, y: e.clientY });
      if (d) {
        drag.current = d;
        setHover(null);
        container.setPointerCapture(e.pointerId);
      }
      return;
    }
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
    const client = { x: e.clientX, y: e.clientY };
    if (!d) {
      if (tool !== 'select') {
        setHover(null);
        return;
      }
      // A screen's name outlines the screen; a node, what a click on it would select.
      const label = e.target instanceof Element ? e.target.closest('[data-screen-label]') : null;
      const hit = hitOf(e.target);
      if (label) setHover(label.getAttribute('data-screen-label'));
      else setHover(hit ? hoverTarget(doc, hit, selection, e.metaKey) : null);
      return;
    }
    if (d.kind === 'move' || d.kind === 'resize' || d.kind === 'draw') {
      edit.update(d, at, client, e.shiftKey);
      return;
    }
    if (d.kind === 'pan') {
      setCamera({ ...d.camera, x: d.camera.x + at.x - d.from.x, y: d.camera.y + at.y - d.from.y });
      return;
    }
    if (!d.moved && Math.hypot(at.x - d.from.x, at.y - d.from.y) < DRAG_SLOP) return;
    d.moved = true;
    if (d.kind === 'press') {
      // Dragging a selected layer moves it.
      const move = edit.startMove(d.target, d.from);
      if (move) {
        drag.current = move;
        setHover(null);
        edit.update(move, at, client, e.shiftKey);
      }
      return;
    }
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
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (box.current?.hasPointerCapture(e.pointerId)) box.current.releasePointerCapture(e.pointerId);
    if (!d) return;
    if (d.kind === 'move' || d.kind === 'resize') void edit.finish(d);
    else if (d.kind === 'draw') {
      setTool('select');
      setToolProps({});
      void edit.finish(d).then((id) => {
        if (typeof id !== 'string') return;
        onSelect([id]);
        // A new text opens for typing; it may only be drawn on the next state.
        if (d.insert === 'text' && !startText.current(id)) editSoon.current = id;
      });
    } else if (d.kind === 'pan') setPanning(false);
    else if (d.kind === 'marquee') {
      setMarquee(null);
      // A click without a drag on the empty canvas clears the selection.
      if (!d.moved && !e.shiftKey) select([]);
    } else if (!d.moved && !e.shiftKey && selection.length > 1) {
      // A click on one node of a group selection keeps only that one.
      select([d.target]);
    }
  };

  /** A drag that ends without its release (cancelled, or the capture lost): its preview goes, nothing is sent. */
  const onPointerCancel = () => {
    const d = drag.current;
    drag.current = null;
    if (d && (d.kind === 'move' || d.kind === 'resize' || d.kind === 'draw')) edit.cancel();
    setMarquee(null);
    setPanning(false);
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (text.editing || tool !== 'select') return;
    // The press captured the pointer, so the event's target is the canvas: find the node under the pointer instead.
    const hit = hitOf(document.elementFromPoint(e.clientX, e.clientY));
    if (!hit || isFilledScreen(doc, hit)) return;
    const next = deeperTarget(doc, hit, selection);
    select([next]);
    // Landing on a text, or on the text already selected, edits it in place.
    if (doc.nodes[next]?.type === 'text') text.start(next);
  };

  const startResize = (e: React.PointerEvent, handle: Handle) => {
    const id = selection[0];
    if (e.button !== 0 || !id) return;
    e.stopPropagation();
    e.preventDefault();
    focusCanvas();
    const d = edit.startResize(id, handle);
    if (!d) return;
    drag.current = d;
    setHover(null);
    box.current?.setPointerCapture(e.pointerId);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && isTextField(e.target instanceof Element ? e.target : null)) return;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) setSpace(true);
      return;
    }
    if (plain && e.shiftKey && ['Digit0', 'Digit1', 'Digit2'].includes(e.code)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Digit1') fitAll();
      else if (e.code === 'Digit2') {
        if (selection.length > 0) fitTo(selection);
      } else {
        const centre = { x: viewport.width / 2, y: viewport.height / 2 };
        setCamera((c) => zoomAt(c, centre, 1 / c.zoom));
      }
      return;
    }
    const toolKey = plain && !e.shiftKey ? TOOL_KEYS[e.key.toLowerCase()] : undefined;
    if (toolKey) {
      e.preventDefault();
      e.stopPropagation();
      chooseTool(toolKey);
      return;
    }
    if (e.key === 'Escape' && (tool !== 'select' || iconOpen)) {
      e.preventDefault();
      e.stopPropagation();
      chooseTool('select');
      return;
    }
    if (e.key === 'Escape' && selection.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setHover(null);
      select(parentSelection(doc, selection));
      return;
    }
    if (readOnly || !plain) return;
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      void removeSelection();
    } else if (e.key === 'Enter' && !e.shiftKey && selection.length === 1) {
      // Enter on a selected text edits it.
      const id = selection[0] ?? '';
      if (doc.nodes[id]?.type === 'text' && text.start(id)) e.preventDefault();
    } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      arrow(e.key, e.shiftKey);
    }
  };

  const selectScreen = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || space) return;
    e.stopPropagation();
    focusCanvas();
    select(e.shiftKey ? toggled(selection, id) : [id]);
    // Dragging a screen's name moves the screen.
    if (!e.shiftKey && tool === 'select') {
      drag.current = { kind: 'press', from: local(e), target: id, moved: false };
      box.current?.setPointerCapture(e.pointerId);
    }
  };

  const shown = (id: string) => {
    const r = rects[id];
    return r ? rectToScreen(r, camera) : null;
  };
  const view = edit.view;
  const toScreen = (r: Rect) => rectToScreen(r, camera);
  const moved = (r: Rect) =>
    view?.delta ? toScreen({ ...r, x: r.x + view.delta.x, y: r.y + view.delta.y }) : toScreen(r);
  const boxes = selection.flatMap((id) => (rects[id] ? [moved(rects[id])] : []));
  const bounds = view?.box ? toScreen(view.box) : unionRect(boxes);
  const hovered = hover && !selection.includes(hover) ? shown(hover) : null;
  // The screen an agent is editing out of sight, the latest first.
  let away: { screen: string; author: string } | null = null;
  let awayAt = -Infinity;
  for (const [id, p] of touched) {
    const screen = chainOf(doc, id)[0];
    const r = screen ? shown(screen) : null;
    if (!screen || !r || !screens.includes(screen) || p.at <= awayAt) continue;
    if (!intersects(r, { x: 0, y: 0, width: viewport.width, height: viewport.height })) {
      away = { screen, author: p.author };
      awayAt = p.at;
    }
  }
  const only = selection.length === 1 ? selection[0] : undefined;
  const resizable =
    only !== undefined && !readOnly && tool === 'select' && !text.editing && !isLocked(doc, only) && !view;
  const line = view?.line;
  const lineStart = line ? worldToScreen({ x: line.x1, y: line.y1 }, camera) : null;
  const lineEnd = line ? worldToScreen({ x: line.x2, y: line.y2 }, camera) : null;
  let cursor = '';
  if (panning) cursor = 'cursor-grabbing';
  else if (space) cursor = 'cursor-grab';
  else if (tool !== 'select') cursor = 'cursor-crosshair';

  return (
    <>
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
        onLostPointerCapture={() => drag.current && onPointerCancel()}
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
            const placed = rects[id];
            const at = picked && placed ? moved(placed) : r;
            return (
              <div
                key={id}
                className={`pointer-events-auto absolute truncate text-[11px] leading-4 ${
                  picked ? 'text-accent-text' : 'text-muted hover:text-foreground'
                }`}
                style={{ left: at.x, top: at.y - 20, maxWidth: Math.max(at.width, 24) }}
                data-screen-label={id}
                onPointerDown={(e) => selectScreen(e, id)}
              >
                {doc.nodes[id]?.name || 'Screen'}
              </div>
            );
          })}
          {view?.target && <Box rect={toScreen(view.target)} className="border border-dashed border-accent" />}
          {hovered && !view && <Box rect={hovered} className="border border-accent" />}
          {boxes.length > 1 && boxes.map((r, i) => <Box key={i} rect={r} className="border border-accent" />)}
          {bounds && <Box rect={bounds} className="border-[1.5px] border-accent" />}
          {bounds &&
            !text.editing &&
            HANDLES.map(({ at, cursor: handleCursor }) => (
              <span
                key={`${at.x}-${at.y}`}
                className={`absolute border border-accent bg-white ${resizable ? 'pointer-events-auto' : ''}`}
                style={{
                  width: HANDLE,
                  height: HANDLE,
                  left: bounds.x + bounds.width * at.x - HANDLE / 2,
                  top: bounds.y + bounds.height * at.y - HANDLE / 2,
                  cursor: resizable ? handleCursor : undefined,
                }}
                onPointerDown={resizable ? (e) => startResize(e, at) : undefined}
              />
            ))}
          {view?.box && bounds && (
            <Chip x={bounds.x + bounds.width / 2} y={bounds.y + bounds.height + 6} accent>
              {Math.round(view.box.width)} × {Math.round(view.box.height)}
            </Chip>
          )}
          {lineStart && lineEnd && (
            <div
              className="absolute rounded-full bg-accent"
              style={{
                left: Math.min(lineStart.x, lineEnd.x) - 1,
                top: Math.min(lineStart.y, lineEnd.y) - 1,
                width: Math.max(2, Math.abs(lineEnd.x - lineStart.x) + 2),
                height: Math.max(2, Math.abs(lineEnd.y - lineStart.y) + 2),
              }}
            />
          )}
          {view?.guides.map((g, i) => {
            const a = worldToScreen(g.axis === 'x' ? { x: g.at, y: g.from } : { x: g.from, y: g.at }, camera);
            const b = worldToScreen(g.axis === 'x' ? { x: g.at, y: g.to } : { x: g.to, y: g.at }, camera);
            return (
              <div
                key={`g${i}`}
                className="absolute bg-danger"
                style={
                  g.axis === 'x'
                    ? { left: a.x - 0.5, top: a.y, width: 1, height: b.y - a.y }
                    : { left: a.x, top: a.y - 0.5, width: b.x - a.x, height: 1 }
                }
              />
            );
          })}
          {view?.distances.map((m, i) => {
            const a = worldToScreen(m.axis === 'x' ? { x: m.from, y: m.at } : { x: m.at, y: m.from }, camera);
            const b = worldToScreen(m.axis === 'x' ? { x: m.to, y: m.at } : { x: m.at, y: m.to }, camera);
            const length = Math.round(m.to - m.from);
            if (length <= 0) return null;
            return (
              <div key={`d${i}`}>
                <div
                  className="absolute bg-danger/70"
                  style={
                    m.axis === 'x'
                      ? { left: a.x, top: a.y - 0.5, width: b.x - a.x, height: 1 }
                      : { left: a.x - 0.5, top: a.y, width: 1, height: b.y - a.y }
                  }
                />
                <Chip x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 8}>
                  {length}
                </Chip>
              </div>
            );
          })}
          {marquee && <Box rect={marquee} className="border border-accent bg-accent/8" />}
          {touchedIds.map((id) => {
            const r = shown(id);
            const p = touched.get(id);
            if (!r || !p) return null;
            const color = authorColor(p.author);
            const parent = doc.nodes[id]?.parent;
            // The tag goes on the top of each batch's work, not on every node inside it.
            const tagged = !parent || !touched.has(parent);
            return (
              <div
                key={`t${id}`}
                className="absolute rounded-[2px] transition-opacity duration-300"
                style={{
                  left: r.x,
                  top: r.y,
                  width: r.width,
                  height: r.height,
                  outline: `2px solid ${color}`,
                  outlineOffset: -1,
                  opacity: Date.now() - p.at < FLASH_MS ? 1 : 0,
                }}
              >
                {tagged && (
                  <span
                    className="absolute bottom-full left-0 mb-0.5 rounded-[3px] px-1 text-[10px] leading-4 whitespace-nowrap text-on-accent"
                    style={{ background: color }}
                  >
                    {p.author}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {away && (
          <div className="pointer-events-auto absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-control px-3 py-1.5 text-[13px] glass-strong">
            <span aria-hidden className="size-2 rounded-full" style={{ background: authorColor(away.author) }} />
            <span>
              {away.author} is editing {doc.nodes[away.screen]?.name || 'a screen'}
            </span>
            <button
              type="button"
              className="font-medium text-accent-text hover:underline"
              onClick={() => onShow?.(away.screen)}
            >
              Show
            </button>
          </div>
        )}

        <div className="num pointer-events-none absolute right-2 bottom-2 rounded-chip bg-panel px-1.5 py-0.5 text-[11px] text-muted shadow-[inset_0_0_0_1px_var(--color-border)]">
          {Math.round(camera.zoom * 100)}%
        </div>
      </div>
      <Toolbar
        tool={tool}
        disabled={readOnly}
        iconOpen={iconOpen}
        onTool={(next) => {
          chooseTool(next);
          focusCanvas();
        }}
        onImage={() => void pickImage()}
        onIconOpen={setIconOpen}
        onIcon={(name) => {
          setIconOpen(false);
          setToolProps({ icon: name, name });
          setTool('icon');
          focusCanvas();
        }}
        onNewScreen={(preset) => void addScreen(preset)}
      />
    </>
  );
}

/** A box of the overlay, in canvas pixels. */
function Box({ rect, className }: { rect: Rect; className: string }) {
  return (
    <div
      className={`absolute ${className}`}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
    />
  );
}

/** A small label of the overlay centred on `x`, its top at `y`: a size or a distance. */
function Chip({
  x,
  y,
  accent = false,
  children,
}: {
  x: number;
  y: number;
  accent?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`num absolute -translate-x-1/2 rounded-[4px] px-1 py-px text-[10px] leading-3.5 whitespace-nowrap text-white ${
        accent ? 'bg-accent' : 'bg-danger'
      }`}
      style={{ left: x, top: y }}
    >
      {children}
    </div>
  );
}
