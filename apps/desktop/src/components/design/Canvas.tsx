import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { api, type Task } from '@/lib/api';
import { type CommandId, isTextField, useCommand } from '@/lib/commands';
import { FLASH_MS, presenceOnFrames, useTouched } from '@/lib/design/activity';
import { menuEntries } from '@/lib/design/canvasMenu';
import {
  canvasColor,
  canvasInk,
  clickFrame,
  drawFrame,
  pageBounds,
  sectionChange,
  stepZoom,
} from '@/lib/design/canvasView';
import { EditQueue, type RunEdit } from '@/lib/design/editQueue';
import { sharpness } from '@/lib/design/elementTree';
import { frameOrigin, frameSrc, realUrl } from '@/lib/design/frameUrl';
import {
  type Camera,
  fitCamera,
  type Point,
  intersects,
  type Rect,
  rectFromPoints,
  rectToScreen,
  rectToWorld,
  screenToWorld,
  unionRect,
  wheelZoomFactor,
  worldToScreen,
  zoomAt,
} from '@/lib/design/geometry';
import type { Placed } from '@/lib/design/images';
import { INTERACT_OFF, type InteractEvent, interacting, interactNext } from '@/lib/design/interact';
import {
  flagChanges,
  newPageName,
  renameChange,
  renameValue,
  reorderAfterChanges,
  reorderChanges,
} from '@/lib/design/layers';
import { pickLive } from '@/lib/design/liveFrames';
import { planMounts } from '@/lib/design/mounts';
import { attachProof, proofLabel } from '@/lib/design/proofs';
import type { FrameMessage } from '@/lib/design/protocol';
import { useResizeTarget } from '@/lib/design/resizing';
import { closeReview, fitBelow, openReview, reviewBarPlace, useReviewAsk } from '@/lib/design/reviewAsk';
import {
  alignChanges,
  distributeChanges,
  isHidden,
  isLocked,
  isSelectable,
  itemOf,
  itemsLabel,
  pruneIds,
  type Selection,
  selectionBounds,
  toggleId,
} from '@/lib/design/selection';
import { groupOf, withTwins } from '@/lib/design/twins';
import type {
  Background,
  CanvasState,
  Change,
  DesignServerConfig,
  Frame,
  ImageRef,
  NewFrame,
  Page,
  PresetId,
  Section,
  ServerStatus,
} from '@/lib/design/types';
import { DEFAULT_PRESET } from '@/lib/design/types';
import { notify } from '@/lib/notify';
import { isWindows } from '@/lib/platform';
import { useStable } from '@/lib/useStable';

import { type MenuItem, useOverlay } from '../Overlay';
import { canvasMenuItems, type MenuActions } from './CanvasMenu';
import { CanvasToolbar, type Tool, type ZoomAction } from './CanvasToolbar';
import { measureText, sectionChrome, uiFont } from './chrome';
import { CommentComposer } from './CommentComposer';
import { CommentPins, pinScreen } from './CommentPins';
import { CommentThread } from './CommentThread';
import { ElementHandles } from './ElementHandles';
import { EmptyCanvas } from './EmptyCanvas';
import { capturingFrames, FrameView, PresenceOutline } from './FrameView';
import { Guides } from './Guides';
import { ImageRefView } from './ImageRefView';
import { Inspector } from './Inspector';
import { LayersPanel } from './LayersPanel';
import { ProofView } from './ProofView';
import { ReviewBar, type ReviewAskView } from './ReviewBar';
import { SectionView } from './SectionView';
import { SelectionView } from './SelectionView';
import { ServerBar } from './ServerBar';
import { ShortcutSheet } from './ShortcutSheet';
import { copyPng } from './shots';
import { useCanvasCommands } from './useCanvasCommands';
import { useCanvasInput } from './useCanvasInput';
import { useElementTree } from './useElementTree';
import { liveFrame, useLiveFrames } from './useFrameBridge';
import { useImageImport } from './useImageImport';
import { useReview } from './useReview';

/** Each page's camera (by root and page), kept for the session so coming back shows the same place. */
const cameras = new Map<string, Camera>();
const cameraKey = (root: string, page: string | undefined) => `${root}\n${page ?? ''}`;

/** How far a press moves before it is a drag, in pixels. */
const DRAG_SLOP = 3;
/** How long the camera must be still before frames come into view load their page. */
const SETTLE_MS = 200;
/** The most pages loaded at once, the ones being captured on their way out included. WebView2 gives each frame of
 * another origin a process of its own (50 to 150 MB): fewer on Windows. */
const LIVE_MAX = isWindows ? 3 : 6;
/** A canvas narrower than this tightens its toolbar and its server bar. */
const NARROW = 480;
/** The room the toolbar takes at the canvas's foot, kept clear when a review fits its sections. */
const TOOLBAR_ROOM = 56;
/** How far outside the canvas a frame still draws its title row and notices, in pixels. */
const CHROME_MARGIN = 200;

const TOOL_COMMANDS = new Map<CommandId, Tool>([
  ['design.tool.move', 'move'],
  ['design.tool.hand', 'hand'],
  ['design.tool.frame', 'frame'],
  ['design.tool.section', 'section'],
  ['design.tool.comment', 'comment'],
  ['design.tool.image', 'image'],
]);

const ZOOM_COMMANDS = new Map<CommandId, ZoomAction>([
  ['design.zoomIn', 'in'],
  ['design.zoomOut', 'out'],
  ['design.zoomFit', 'fit'],
  ['design.zoomSelection', 'selection'],
  ['design.zoomActual', 'actual'],
]);

const CANVAS_COMMANDS: CommandId[] = [...TOOL_COMMANDS.keys(), ...ZOOM_COMMANDS.keys(), 'design.escape'];

/** What the pointer is doing between its press and its release. */
type Drag = { kind: 'pan'; from: Point; camera: Camera } | { kind: 'draw'; tool: 'frame' | 'section'; from: Point };

const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 8);

export type CanvasProps = {
  projectId: string;
  state: CanvasState;
  server: ServerStatus | null;
  config: DesignServerConfig | null;
  /** The view is on screen (its commands act only then). */
  visible: boolean;
  apply: (label: string, changes: Change[]) => Promise<CanvasState | null>;
  undo: () => Promise<CanvasState | null>;
  redo: () => Promise<CanvasState | null>;
  addFrame: (spec: NewFrame) => Promise<string[]>;
  onStart: () => void;
  onStop: () => void;
  onSaveConfig: (config: DesignServerConfig) => void;
  /** The project's open tasks, newest first, a proof can be attached to. */
  tasks: Task[];
  /** Every task of the project, done and archived too: the one a proof is attached to is shown whatever its state. */
  allTasks: Task[];
  taskKey: (task: Task) => string;
  /** Leaves a comment on a board task (a proof attached to it). */
  onTaskComment: (taskId: string, body: string) => void;
  /** Opens an address in the built-in browser. */
  onBrowse: ((url: string, title: string) => void) | null;
  /** The agents' open review asks of this root, newest first: the focused one shows its bar, else a pill offers one. */
  reviewAsks?: ReviewAskView[];
};

/**
 * The code canvas: the page's sections, frames (live pages of the app, or their last capture) and images on an
 * infinite surface under one `translate scale` transform, a screen-space layer above for what keeps its size (titles,
 * notices, an agent's marks), the server bar, the toolbar at the bottom centre and, on an empty page, the empty state.
 * Wheel pans, pinch or ⌘-wheel zooms at the pointer; Space-drag, the hand tool and the middle button pan. The frame
 * tool places the toolbar's preset with a click or draws a free-size frame; the section tool draws a section. The move
 * tool selects, moves, resizes and copies (`useCanvasInput`); the keys edit the selection (`useCanvasCommands`).
 */
export function Canvas({
  projectId,
  state,
  server,
  config,
  visible,
  apply,
  undo,
  redo,
  addFrame,
  onStart,
  onStop,
  onSaveConfig,
  tasks,
  allTasks,
  taskKey,
  onTaskComment,
  onBrowse,
  reviewAsks = [],
}: CanvasProps) {
  const { root, canvas } = state;
  const box = useRef<HTMLDivElement>(null);
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  // The page shown: the one picked in the layers panel, else the first (a removed page falls back to it).
  const [pageId, setPageId] = useState<string | null>(null);
  const page = canvas.pages.find((p) => p.id === pageId) ?? canvas.pages[0];
  const camKey = cameraKey(root, page?.id);
  const [camera, setCamera] = useState<Camera>(() => cameras.get(camKey) ?? { x: 0, y: 0, zoom: 1 });
  const cameraRef = useRef(camera);
  const needsFit = useRef(!cameras.has(camKey));
  // The camera frames load their pages for: it follows a glide (a pan, a wheel zoom) once it rests, and a jump (the
  // first fit, a page switch, a zoom action) at once. Null until the page's first fit: no page loads for a camera
  // that is about to move.
  const [settled, setSettled] = useState<Camera | null>(() => cameras.get(camKey) ?? null);
  // Another page: its own camera, or all of it in view the first time.
  const [cameraFor, setCameraFor] = useState(camKey);
  if (cameraFor !== camKey) {
    setCameraFor(camKey);
    const saved = cameras.get(camKey);
    needsFit.current = !saved;
    if (saved) setCamera(saved);
    setSettled(saved ?? null);
  }
  /** Moves the camera at once, frames following without waiting for it to rest. */
  const jump = useCallback((next: Camera | ((c: Camera) => Camera)) => {
    const to = typeof next === 'function' ? next(cameraRef.current) : next;
    cameraRef.current = to;
    setCamera(to);
    setSettled(to);
  }, []);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [tool, setTool] = useState<Tool>('move');
  const [interactState, setInteractState] = useState(INTERACT_OFF);
  const interact = interacting(interactState);
  const interactWith = useCallback((event: InteractEvent) => setInteractState((s) => interactNext(s, event)), []);
  // The rename field open, on the canvas (a frame's title, a section's label) or in the layers panel.
  const [renaming, setRenaming] = useState<{ id: string; place: 'canvas' | 'layers' } | null>(null);
  // The I tool's image, picked and kept, waiting for a click to place it.
  const [pendingImage, setPendingImage] = useState<Placed | null>(null);
  // Image files dragged over the canvas.
  const [dropping, setDropping] = useState(false);
  const { openMenu, confirm } = useOverlay();
  const [framePreset, setFramePreset] = useState<PresetId>(DEFAULT_PRESET);
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const [draft, setDraft] = useState<Rect | null>(null);
  const [preview, setPreview] = useState<`#${string}` | null>(null);
  const drag = useRef<Drag | null>(null);
  // A pan or wheel moves the camera once a frame, whatever the events' rate.
  const pending = useRef<Camera | null>(null);
  const raf = useRef(0);
  // The running scale of a WebKit pinch, between its gesturestart and gestureend.
  const gesture = useRef<number | null>(null);

  const [selection, setSelection] = useState<Selection>({ page: '', ids: [] });
  // What is selected and still there and free (an undo or an agent may have taken it away, the eye or the lock
  // taken it out of reach).
  const selected = useMemo(
    () =>
      page && selection.page === page.id
        ? pruneIds(page, selection.ids).filter((id) => {
            const found = itemOf(page, id);
            return found !== null && isSelectable(page, found.item);
          })
        : [],
    [page, selection],
  );
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const select = useCallback((ids: string[]) => setSelection({ page: page?.id ?? '', ids }), [page?.id]);
  // The UI's font, for the canvas's labels to know their width (read once, as the canvas opens).
  const font = useMemo(uiFont, []);
  // Edits one after another, each built from the newest canvas (the last answer may not be shown yet).
  const stateRef = useRef(state);
  stateRef.current = state;
  const queue = useMemo(() => new EditQueue(apply, () => stateRef.current), [apply]);
  const shownPage = page?.id;
  const run = useCallback<RunEdit>(
    (label, build) =>
      queue.run(label, (s) => {
        const p = s.canvas.pages.find((x) => x.id === shownPage) ?? s.canvas.pages[0];
        return p ? build(p, s.canvas.picks) : [];
      }),
    [queue, shownPage],
  );
  const [sheet, setSheet] = useState(false);
  const closeSheet = useCallback(() => setSheet(false), []);
  // The frames holding a live page, and those being captured on their way out.
  const [mounts, setMounts] = useState<{ mounted: Set<string>; retiring: Set<string> }>(() => ({
    mounted: new Set(),
    retiring: new Set(),
  }));
  const resizeTarget = useResizeTarget();
  const review = useReview({
    projectId,
    root,
    server,
    page,
    canvas,
    mounted: mounts.mounted,
    queue,
    newId,
    onTaskComment,
  });
  // The selected element's handles, when its panel can write its size.
  const resizeFrame = page?.frames.find((f) => f.id === review.element?.frameId);
  const resizable =
    resizeTarget &&
    resizeFrame &&
    resizeTarget.frameId === resizeFrame.id &&
    resizeTarget.path === review.element?.facts.path
      ? { frame: resizeFrame, target: resizeTarget }
      : null;
  // What reads `liveFrame` while rendering (the panel, the menu) follows the frames coming and going live.
  useLiveFrames();
  const { element, clearElement } = review;
  const tree = useElementTree(root);
  const input = useCanvasInput({ page, camera, selected, select, run, newId });
  const imports = useImageImport({ projectId, root, run, select, newId });

  /** Opens the rename field of `id`: on the canvas when its title is in view (a frame, a section), else in the layers. */
  const startRename = useCallback(
    (id: string, place?: 'canvas' | 'layers') => {
      if (!page) return;
      const found = itemOf(page, id);
      if (!found) return;
      let where = place;
      if (!where) {
        const r = rectToScreen(found.item, cameraRef.current);
        const onScreen = r.x + r.width > 0 && r.x < viewport.width && r.y > 24 && r.y < viewport.height;
        where = found.kind !== 'image' && onScreen && !isLocked(page, found.item) ? 'canvas' : 'layers';
      }
      setRenaming({ id, place: where });
    },
    [page, viewport],
  );
  // The item being renamed went (an agent, an undo): its field closes and the keys come back to the canvas, rather
  // than staying with a field that is no longer there.
  const renamingGone = renaming !== null && (!page || itemOf(page, renaming.id) === null);
  useEffect(() => {
    if (!renamingGone) return;
    setRenaming(null);
    box.current?.focus({ preventScroll: true });
  }, [renamingGone]);
  /** A rename field closed: the new name kept (one undo step), unless it was cancelled or is the same. */
  const finishRename = useCallback(
    (id: string, value: string | null) => {
      setRenaming(null);
      box.current?.focus({ preventScroll: true });
      if (value === null) return;
      void run('Rename', (p) => {
        const found = itemOf(p, id);
        const name = found ? renameValue(value, found.item.name) : null;
        const change = name === null ? null : renameChange(p, id, name);
        return change ? [change] : [];
      });
    },
    [run],
  );

  const perform = useCanvasCommands({
    visible,
    page,
    selected,
    select,
    run,
    // After the edits already queued (a held arrow's nudges): an undo between two of them would undo the wrong one.
    undo: () => void queue.after(undo),
    redo: () => void queue.after(redo),
    canUndo: state.canUndo,
    canRedo: state.canRedo,
    newId,
    onShortcuts: () => setSheet((open) => !open),
    onRename: () => {
      const [id] = selected;
      if (id) startRename(id);
    },
    onPasteImages: (files) => {
      const centre = screenToWorld({ x: viewport.width / 2, y: viewport.height / 2 }, cameraRef.current);
      void imports.fromFiles(files, true).then((placed) => imports.place(placed, centre));
    },
  });
  const background: Background = preview ?? canvas.background;
  const ink = useMemo(() => canvasInk(background), [background]);

  useLayoutEffect(() => {
    cameraRef.current = camera;
    cameras.set(cameraFor, camera);
  }, [camera, cameraFor]);

  const moveCamera = useCallback((next: (c: Camera) => Camera) => {
    pending.current = next(pending.current ?? cameraRef.current);
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const to = pending.current;
      pending.current = null;
      if (to) setCamera(to);
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  // The Design view shown: keys go to the canvas. Hidden (another tab or project), what floats over it closes: the
  // proof and the shortcut sheet listen to Escape in the whole window.
  const { setProof: closeProofOf } = review;
  useEffect(() => {
    if (visible) box.current?.focus({ preventScroll: true });
    else {
      setSheet(false);
      closeProofOf(null);
    }
  }, [visible, closeProofOf]);

  // A kept colour ends its preview.
  useEffect(() => {
    if (preview !== null && canvas.background === preview) setPreview(null);
  }, [canvas.background, preview]);

  /** Where a pointer is on the canvas, in its pixels. */
  const local = useCallback((e: { clientX: number; clientY: number }): Point => {
    const c = box.current?.getBoundingClientRect();
    return { x: e.clientX - (c?.left ?? 0), y: e.clientY - (c?.top ?? 0) };
  }, []);

  useLayoutEffect(() => {
    const container = box.current;
    if (!container) return;
    const read = () => setViewport({ width: container.clientWidth, height: container.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const fitAll = useCallback(
    (maxZoom?: number) => {
      const bounds = page ? pageBounds(page) : null;
      if (viewport.width === 0) return;
      if (!bounds) {
        jump({ x: viewport.width / 2, y: viewport.height / 2, zoom: 1 });
        return;
      }
      jump(fitCamera(bounds, viewport, 80, maxZoom));
    },
    [page, viewport, jump],
  );

  // A canvas seen for the first time this session opens with all of it in view, at 100 % at most.
  useLayoutEffect(() => {
    if (!needsFit.current || viewport.width === 0) return;
    needsFit.current = false;
    fitAll(1);
  }, [viewport, fitAll]);

  const zoom = useCallback(
    (action: ZoomAction) => {
      const centre = { x: viewport.width / 2, y: viewport.height / 2 };
      if (action === 'in' || action === 'out') {
        jump((c) => zoomAt(c, centre, stepZoom(c.zoom, action) / c.zoom));
      } else if (action === 'actual') {
        jump((c) => zoomAt(c, centre, 1 / c.zoom));
      } else {
        // To the selection, or everything when nothing is selected.
        const bounds = action === 'selection' && page ? selectionBounds(page, selected) : null;
        if (bounds && viewport.width > 0) jump(fitCamera(bounds, viewport, 80));
        else fitAll();
      }
    },
    [viewport, fitAll, page, selected, jump],
  );

  // An agent's review asked here (`openReview`, from the inbox or the pill): its page, its sections selected, then
  // fitted once the viewport is known. Each focus is taken once: the canvas is free to move after.
  const focus = useReviewAsk(root);
  const reviewing = focus ? (reviewAsks.find((r) => r.ask.id === focus.askId) ?? null) : null;
  const [fitTo, setFitTo] = useState<{ page: string; ids: string[] } | null>(null);
  const takenFocus = useRef<typeof focus>(null);
  const showInFocus = useCallback((pageOf: string, ids: string[]) => {
    setPageId(pageOf);
    setSelection({ page: pageOf, ids });
    setFitTo({ page: pageOf, ids });
  }, []);
  useEffect(() => {
    if (!focus || takenFocus.current === focus || !canvas.pages.some((p) => p.id === focus.page)) return;
    takenFocus.current = focus;
    showInFocus(focus.page, focus.sections);
  }, [focus, canvas.pages, showInFocus]);
  useEffect(() => {
    // A review's sections fit under its bar: while the inbox has not given the ask yet, the bar isn't there to measure.
    if (!fitTo || viewport.width === 0 || page?.id !== fitTo.page || (focus && !reviewing)) return;
    setFitTo(null);
    const bounds = selectionBounds(page, fitTo.ids);
    // In the room the review bar leaves below it, above the toolbar.
    const bar = box.current?.querySelector<HTMLElement>('[data-review-bar]');
    const top = bar ? bar.offsetTop + bar.offsetHeight : 0;
    if (bounds) jump(fitBelow(bounds, viewport, top, TOOLBAR_ROOM));
  }, [fitTo, page, viewport, jump, focus, reviewing]);
  // The review bar sits top centre, under the server bar when the canvas is too narrow for both side by side. Read
  // again whenever the server bar or the canvas changes size (the server starts, its address shows, the window narrows).
  const [serverBar, setServerBar] = useState({ right: 0, bottom: 0 });
  useLayoutEffect(() => {
    const container = box.current;
    if (!container) return;
    const read = () => {
      const bar = container.querySelector<HTMLElement>('[data-server-bar]');
      const next = bar
        ? { right: bar.offsetLeft + bar.offsetWidth, bottom: bar.offsetTop + bar.offsetHeight }
        : { right: 0, bottom: 0 };
      setServerBar((now) => (now.right === next.right && now.bottom === next.bottom ? now : next));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(container);
    const bar = container.querySelector('[data-server-bar]');
    if (bar) observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  const barPlace = reviewBarPlace(viewport.width, serverBar);
  const offered = reviewing ? null : reviewAsks.find((r) => !r.snoozed && r.ask.body.kind === 'review');

  // The I tool: a file of the Mac is picked and kept at once, then a click places it.
  const picking = useRef(false);
  const pickImage = useCallback(async () => {
    if (picking.current) return;
    picking.current = true;
    try {
      const path = await api.designPickImage(projectId);
      const placed = path === null ? null : await imports.fromPath(path);
      setPendingImage(placed);
      setTool((t) => (placed && t === 'image' ? t : 'move'));
    } catch (e) {
      notify.error('Couldn’t open the image', e);
      setTool('move');
    } finally {
      picking.current = false;
      box.current?.focus({ preventScroll: true });
    }
  }, [projectId, imports]);

  const chooseTool = useCallback(
    (next: Tool) => {
      setTool(next);
      // A pick still open from before lands nowhere: only the next one counts.
      setPendingImage(null);
      box.current?.focus({ preventScroll: true });
      if (next === 'image') void pickImage();
    },
    [pickImage],
  );

  /** Escape: the comment being written, the thread open, the element; back to the move tool, out of interact mode, then
   * nothing selected. */
  const { composer, thread, cancelComment, setThread } = review;
  const escape = useCallback(() => {
    if (composer) cancelComment();
    else if (thread) setThread(null);
    else if (element) clearElement();
    else if (tool !== 'move') {
      setTool('move');
      setPendingImage(null);
    } else if (interact) interactWith({ type: 'escape' });
    else select([]);
  }, [tool, interact, select, interactWith, composer, cancelComment, thread, setThread, element, clearElement]);

  useCommand(CANVAS_COMMANDS, (id) => {
    if (!visible) return;
    const toolId = TOOL_COMMANDS.get(id);
    const zoomAction = ZOOM_COMMANDS.get(id);
    if (toolId) chooseTool(toolId);
    else if (zoomAction) zoom(zoomAction);
    else if (id === 'design.escape') escape();
  });

  // Two-finger scroll pans; a pinch (Ctrl+wheel on macOS) or ⌘-scroll zooms at the pointer. Native listeners: React's
  // wheel handler is passive and cannot keep the page from zooming.
  useEffect(() => {
    const container = box.current;
    if (!container) return;
    const onWheel = (e: WheelEvent) => {
      // Menus and fields over the canvas scroll themselves.
      if (e.target instanceof Element && e.target.closest('[data-canvas-ui]')) return;
      e.preventDefault();
      const unit = [1, 16, container.clientHeight][e.deltaMode] ?? 1;
      if (e.ctrlKey || e.metaKey) {
        if (gesture.current !== null) return;
        const at = local(e);
        const factor = wheelZoomFactor(e.deltaY * unit, e.ctrlKey);
        moveCamera((c) => zoomAt(c, at, factor));
      } else {
        moveCamera((c) => ({ ...c, x: c.x - e.deltaX * unit, y: c.y - e.deltaY * unit }));
      }
    };
    const isGesture = (e: Event): e is Event & { scale: number; clientX: number; clientY: number } =>
      'scale' in e && 'clientX' in e && 'clientY' in e;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gesture.current = 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      if (!isGesture(e)) return;
      const factor = e.scale / (gesture.current ?? 1);
      gesture.current = e.scale;
      const at = local(e);
      moveCamera((c) => zoomAt(c, at, factor));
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
  }, [local, moveCamera]);

  /** The frame whose page is under the pointer (its shield), in move or comment mode. */
  const shieldOf = (target: EventTarget | null): string | null =>
    target instanceof Element ? (target.closest<HTMLElement>('[data-shield-id]')?.dataset.shieldId ?? null) : null;
  const frameAt = (id: string | null) => (id && page ? page.frames.find((f) => f.id === id) : undefined);
  /** The component a comment named at `path` of a frame's page, for a proof's label. */
  const componentOf = (frameId: string, path: string | undefined): string | null =>
    canvas.comments.find((c) => c.frame === frameId && c.anchor?.path === path && c.anchor?.component)?.anchor
      ?.component ?? null;
  /** A point of the canvas in the frame's page (its viewport's CSS pixels). */
  const inFrame = (frame: Frame, at: Point): Point => {
    const w = screenToWorld(at, camera);
    return { x: w.x - frame.x, y: w.y - frame.y };
  };
  // The frame whose page draws the hover box, and a press on a frame's page that may be a click on an element.
  const hoverFrame = useRef<string | null>(null);
  const press = useRef<{ frameId: string; from: Point; additive: boolean } | null>(null);
  /** The pointer over a frame's page: its agent outlines the element under it (the previous frame's lets go). */
  const hoverElement = (target: EventTarget | null, at: Point | null) => {
    const id = shieldOf(target);
    if (hoverFrame.current && hoverFrame.current !== id)
      liveFrame(root, hoverFrame.current)?.send({ type: 'clearHover' });
    hoverFrame.current = id;
    const frame = frameAt(id);
    if (frame && at) liveFrame(root, frame.id)?.send({ type: 'hover', ...inFrame(frame, at) });
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const container = box.current;
    if (!container) return;
    container.focus({ preventScroll: true });
    window.getSelection()?.removeAllRanges();
    const at = local(e);
    if (e.button === 1 || (e.button === 0 && (space || tool === 'hand'))) {
      e.preventDefault();
      drag.current = { kind: 'pan', from: at, camera };
      setPanning(true);
      container.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    if (tool === 'frame' || tool === 'section') {
      drag.current = { kind: 'draw', tool, from: at };
      container.setPointerCapture(e.pointerId);
      return;
    }
    if (tool === 'image') {
      // The picked image lands where the click is.
      if (pendingImage) void imports.place([pendingImage], screenToWorld(at, camera));
      setPendingImage(null);
      setTool('move');
      return;
    }
    // In interact mode the pointer is the pages', nothing is selected.
    if (interact) return;
    const shield = shieldOf(e.target);
    if (tool === 'comment') {
      // The comment tool: the element clicked is captured and the composer opens on it (a locked frame takes none).
      const frame = frameAt(shield);
      if (frame && page && !isLocked(page, frame)) {
        select([frame.id]);
        review.pickElement(frame, inFrame(frame, at), false, true);
      }
      return;
    }
    if (tool !== 'move') return;
    // A notice's button over a frame keeps its click.
    if (e.target instanceof Element && e.target.closest('button, a, input')) return;
    setSheet(false);
    // A press on a frame's page selects the frame (a drag moves it); a click there selects the element, ⇧ adds one.
    // Anywhere else (a title row, a section, the empty canvas) the element is let go.
    press.current = shield ? { frameId: shield, from: at, additive: e.shiftKey } : null;
    if (!shield) clearElement();
    if (input.down({ target: e.target, shiftKey: shield ? false : e.shiftKey }, at)) {
      container.setPointerCapture(e.pointerId);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) {
      // No button down any more (the release was lost): the gesture ends where it was, unkept.
      if (input.busy() && e.buttons === 0) input.cancel();
      else if (input.busy()) {
        hoverElement(null, null);
        input.move(e, local(e));
      } else if ((tool === 'move' || tool === 'comment') && !space && !interact && e.buttons === 0) {
        hoverElement(e.target, local(e));
        // Over a frame's page the agent outlines the element: the frame itself is not outlined too.
        if (tool === 'move') input.over(shieldOf(e.target) ? null : e.target);
      }
      return;
    }
    const at = local(e);
    if (d.kind === 'pan') {
      moveCamera(() => ({ ...d.camera, x: d.camera.x + at.x - d.from.x, y: d.camera.y + at.y - d.from.y }));
      return;
    }
    if (Math.hypot(at.x - d.from.x, at.y - d.from.y) >= DRAG_SLOP) setDraft(rectFromPoints(d.from, at));
  };

  const finishDraw = async (d: Extract<Drag, { kind: 'draw' }>, at: Point) => {
    if (!page) return;
    const moved = Math.hypot(at.x - d.from.x, at.y - d.from.y) >= DRAG_SLOP;
    const world = rectToWorld(rectFromPoints(d.from, at), camera);
    setTool('move');
    if (d.tool === 'section') {
      await queue.after(() => apply('Add a section', [sectionChange(page, world, newId())]));
      return;
    }
    const spec = moved ? drawFrame(page, world) : clickFrame(page, framePreset, screenToWorld(d.from, camera));
    await queue.after(async () => {
      await addFrame(spec);
      return null;
    });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    const pressed = press.current;
    press.current = null;
    if (pressed) {
      const at = local(e);
      const frame = frameAt(pressed.frameId);
      if (frame && Math.hypot(at.x - pressed.from.x, at.y - pressed.from.y) < DRAG_SLOP) {
        review.pickElement(frame, inFrame(frame, pressed.from), pressed.additive, false);
      }
    }
    // Kept before the capture goes, so losing it does not cancel the gesture.
    if (!d && input.busy()) void input.up();
    if (box.current?.hasPointerCapture(e.pointerId)) box.current.releasePointerCapture(e.pointerId);
    setDraft(null);
    if (!d) return;
    if (d.kind === 'pan') setPanning(false);
    else void finishDraw(d, local(e));
  };

  const onPointerCancel = () => {
    drag.current = null;
    press.current = null;
    setDraft(null);
    setPanning(false);
    input.cancel();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // A card or dialog over the canvas keeps its keys (Z does not toggle interact mode behind it).
    if (e.target instanceof Element && e.target.closest('[data-command-scope="designOverlay"]')) return;
    const field = e.target instanceof Element && isTextField(e.target);
    // By the physical key, so Z holds on any layout (and ⌘Z, undo, keeps its own key).
    if (e.code === 'KeyZ') {
      interactWith({
        type: 'keydown',
        key: e.code,
        modifier: e.metaKey || e.ctrlKey || e.altKey,
        field,
        repeat: e.repeat,
      });
      return;
    }
    if (e.code !== 'Space' || e.target !== e.currentTarget) return;
    e.preventDefault();
    if (!e.repeat) setSpace(true);
  };

  // While Z is held its release is watched in the whole window. A click into a page takes the keys with it: they come
  // back to the canvas at once, so the release is still seen. The app going to the back ends the hold.
  const held = interactState.held;
  useEffect(() => {
    if (!held) return;
    const onKeyUp = (e: KeyboardEvent) => interactWith({ type: 'keyup', key: e.code });
    const onBlur = () =>
      window.setTimeout(() => {
        const at = document.activeElement;
        if (at instanceof HTMLIFrameElement && box.current?.contains(at)) box.current.focus({ preventScroll: true });
        else interactWith({ type: 'blur' });
      }, 0);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [held, interactWith]);

  /** A double-click on a frame's title or a section's name renames it in place. */
  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (tool !== 'move' || interact) return;
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-rename-id]');
    const id = el?.dataset.renameId;
    if (id) startRename(id, 'canvas');
  };

  /**
   * The canvas menu for `ids` (the selection a right click made). On one frame it also comments on the element at `at`
   * (the canvas's pixels, a right click on its page), copies a 2× PNG of it, and opens its page in the browser.
   */
  const menuFor = (ids: string[], at: Point | null = null): MenuItem[] => {
    if (!page) return [];
    const frame = ids.length === 1 ? frameAt(ids[0] ?? null) : undefined;
    const actions: MenuActions = {};
    if (frame) {
      if (liveFrame(root, frame.id) && at && !isLocked(page, frame)) {
        actions.commentHere = () => review.pickElement(frame, inFrame(frame, at), false, true);
      }
      // A frame whose page isn't live is captured offscreen.
      actions.capturePng = () => void copyPng({ root, frame, server }, { kind: 'frame' }, frame.name);
      const url = realUrl(server, frame.url);
      if (url && onBrowse) actions.openInBrowser = () => onBrowse(url, frame.name);
    }
    return canvasMenuItems(menuEntries(page, ids), perform, actions);
  };

  const onContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!page || interact || tool !== 'move') return;
    if (e.target instanceof Element && e.target.closest('[data-canvas-ui]')) return;
    const id =
      e.target instanceof Element ? e.target.closest<HTMLElement>('[data-select-id]')?.dataset.selectId : undefined;
    let ids: string[] = [];
    if (id) ids = selected.includes(id) ? selected : [id];
    select(ids);
    openMenu(e, menuFor(ids, shieldOf(e.target) === id ? local(e) : null));
  };

  // Image files from Finder: the webview gives them to the page (`dragDropEnabled` is false), as in dev:web.
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');
  const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dropping) setDropping(true);
  };
  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    setDropping(false);
    if (!hasFiles(e)) return;
    e.preventDefault();
    const at = screenToWorld(local(e), camera);
    const files = [...e.dataTransfer.files];
    void imports.fromFiles(files, false).then((placed) => imports.place(placed, at));
  };

  // Frames: those `pickLive` keeps once the camera has been still a moment hold a live page, never more than
  // `LIVE_MAX` counting the ones still being captured; the server must run and serve this root.
  const frames = useMemo(() => (page ? page.frames.filter((f) => !isHidden(page, f)) : []), [page]);
  useEffect(() => {
    // Not before the page's first fit (its camera is still the last page's, or the origin).
    if (needsFit.current) return;
    const timer = window.setTimeout(() => setSettled(camera), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [camera]);
  const serving = frameSrc(server, root, '/') !== null;
  // The frames the user works in stay live out of view: the element selected, the comment being written, the thread,
  // those whose elements the layers show.
  const keepKey = [element?.frameId, composer?.frameId, review.comment?.frame, ...tree.kept]
    .filter((id): id is string => id !== undefined)
    .join(',');
  const wanted = useMemo(() => {
    if (viewport.width === 0 || !serving || !settled) return new Set<string>();
    const keep = keepKey ? keepKey.split(',') : [];
    return pickLive(frames, settled, viewport, { max: LIVE_MAX, keep });
  }, [frames, settled, viewport, serving, keepKey]);
  useEffect(() => {
    setMounts((m) => {
      // No server: nothing to capture, every page goes at once.
      if (!serving) return m.mounted.size === 0 ? m : { mounted: new Set(), retiring: new Set() };
      const shown = new Set(frames.map((f) => f.id));
      const mounted = new Set([...m.mounted].filter((id) => shown.has(id)));
      const retiring = new Set([...m.retiring].filter((id) => mounted.has(id)));
      const plan = planMounts(mounted, wanted, retiring, LIVE_MAX, capturingFrames(root));
      const changed =
        mounted.size !== m.mounted.size ||
        plan.mount.length + plan.retire.length + plan.revive.length + plan.drop.length > 0;
      if (!changed) return m;
      // Pages waiting for room take it from those on their way out whose capture has not started.
      for (const id of plan.drop) {
        mounted.delete(id);
        retiring.delete(id);
      }
      for (const id of plan.mount) mounted.add(id);
      for (const id of plan.retire) retiring.add(id);
      for (const id of plan.revive) retiring.delete(id);
      return { mounted, retiring };
    });
  }, [wanted, frames, serving, mounts, root]);
  // WebKit draws a page's own layers (fixed bars, what scrolls) once and stretches them as the canvas zooms in: past
  // 100 % they are drawn denser, while pages are on screen.
  const dense = visible && settled && mounts.mounted.size > 0 ? sharpness(settled.zoom) : 1;
  useEffect(() => {
    void api.designSharpness(dense).catch(() => {});
  }, [dense]);
  useEffect(() => () => void api.designSharpness(1).catch(() => {}), []);
  const onRetired = useCallback((id: string) => {
    setMounts((m) => {
      if (!m.retiring.has(id)) return m;
      const mounted = new Set(m.mounted);
      const retiring = new Set(m.retiring);
      mounted.delete(id);
      retiring.delete(id);
      return { mounted, retiring };
    });
  }, []);
  // Escape in a page leaves interact mode: the keys come back to the canvas, out of the page's iframe.
  const leaveInteract = useCallback(() => {
    interactWith({ type: 'escape' });
    box.current?.focus({ preventScroll: true });
  }, [interactWith]);
  const onRenameItem = useCallback((id: string, value: string | null) => finishRename(id, value), [finishRename]);
  const origin = frameOrigin(server);
  const picks = useMemo(() => new Set(Object.values(canvas.picks)), [canvas.picks]);
  const touched = useTouched(state.file);
  const onFrames = useMemo(() => presenceOnFrames(touched, canvas), [touched, canvas]);
  // Items at the place a gesture shows them, until it is kept.
  const { boxes } = input.preview;
  const placed = <T extends Frame | Section | ImageRef>(item: T): T => {
    const b = boxes[item.id];
    return b ? { ...item, ...b } : item;
  };
  const previewing = Object.keys(boxes).length > 0;
  const shownFrames = previewing ? frames.map(placed) : frames;
  const sections = page ? page.sections.filter((s) => !s.hidden).map(placed) : [];
  const images = page ? page.images.filter((i) => !isHidden(page, i)).map(placed) : [];
  const empty = !page || page.frames.length + page.images.length + page.sections.length === 0;
  // The sections' names on screen, and the frames' title rows that give way to them.
  const chrome = sectionChrome(sections, shownFrames, camera, (s) => measureText(s.name, `500 12px ${font}`));

  // The selection as drawn: its items, the twins that go along, what the pointer is over, and the box around it all.
  const shownById = new Map<string, Rect>([...sections, ...images, ...shownFrames].map((i) => [i.id, i]));
  const placedOf = (id: string) => {
    const rect = shownById.get(id);
    return rect ? [{ id, rect }] : [];
  };
  const selectedRects = selected.flatMap(placedOf);
  const twinRects =
    page && selected.length > 0
      ? withTwins(page, selected)
          .filter((id) => !selected.includes(id))
          .flatMap(placedOf)
      : [];
  const bounds = unionRect(selectedRects.map((p) => p.rect));
  const mode = input.preview.mode;
  const hovered =
    tool === 'move' && !interact && !mode && input.hover && !selected.includes(input.hover)
      ? shownById.get(input.hover)
      : null;
  const units = page ? new Set(selected.map((id) => groupOf(page, id)[0])).size : 0;
  const runAlign = (verb: string, build: (p: Page, picks: Record<string, string>) => Change[]) => {
    if (page) void run(`${verb} ${itemsLabel(page, selected)}`, build);
  };
  const shields = !interact || panning || space;
  let agentMode: 'select' | 'interact' | 'comment' = tool === 'comment' ? 'comment' : 'select';
  if (interact) agentMode = 'interact';

  // An element stays selected while its frame does (a press on a locked frame's page selects no frame: it stays too).
  const selectedKey = selected.join(',');
  const elementRef = useRef(element);
  elementRef.current = element;
  useEffect(() => {
    const e = elementRef.current;
    if (e && selectedKey !== '' && !selectedKey.split(',').includes(e.frameId)) clearElement();
  }, [selectedKey, clearElement]);
  // Interacting with the pages: no element is outlined.
  useEffect(() => {
    if (!interact || !hoverFrame.current) return;
    liveFrame(root, hoverFrame.current)?.send({ type: 'clearHover' });
    hoverFrame.current = null;
  }, [interact, root]);
  const isLive = useCallback((id: string) => mounts.mounted.has(id) && liveFrame(root, id) !== null, [mounts, root]);
  const elementFrame = element?.frameId;
  const elementPath = element?.facts.path;
  const elementAt = useMemo(
    () => (elementFrame && elementPath ? { frameId: elementFrame, path: elementPath } : null),
    [elementFrame, elementPath],
  );
  const onFrameMessage = useStable((frameId: string, message: FrameMessage) => {
    review.onFrameMessage(frameId, message);
    tree.onFrameMessage(frameId, message);
  });
  const proofRows = useMemo(() => {
    if (!page) return [];
    const frameIds = new Set(page.frames.map((f) => f.id));
    return canvas.proofs
      .filter((p) => frameIds.has(p.frame))
      .sort((a, b) => b.at - a.at)
      .map((p) => ({
        id: p.id,
        label: proofLabel(p, frameAt(p.frame), componentOf(p.frame, p.path)),
        done: !!p.after,
      }));
    // `frameAt` and `componentOf` read the page and the comments, both in the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, canvas.proofs, canvas.comments]);

  let cursor = '';
  if (panning) cursor = 'cursor-grabbing';
  else if (space || tool === 'hand') cursor = 'cursor-grab';
  else if (tool === 'frame' || tool === 'section' || (tool === 'image' && pendingImage)) cursor = 'cursor-crosshair';

  // The layers panel's actions: each one batch, one undo step.
  const selectRow = (id: string, add: boolean) => {
    if (!page) return;
    clearElement();
    const found = itemOf(page, id);
    if (!found || !isSelectable(page, found.item)) return;
    select(add ? toggleId(selected, id) : [id]);
  };
  const toggleFlag = (id: string, flag: 'hidden' | 'locked') => {
    const found = page ? itemOf(page, id) : null;
    if (!found) return;
    const verbs = { hidden: ['Hide', 'Show'], locked: ['Lock', 'Unlock'] } as const;
    const verb = verbs[flag][found.item[flag] ? 1 : 0];
    void run(`${verb} ${found.item.name}`, (p) => flagChanges(p, id, flag));
  };
  const reorder = (id: string, to: { before: string | null } | { after: string }) => {
    const found = page ? itemOf(page, id) : null;
    if (!found) return;
    void run(`Move ${found.item.name} in the layers`, (p, picks) =>
      'after' in to ? reorderAfterChanges(p, id, to.after, picks) : reorderChanges(p, id, to.before, picks),
    );
  };
  const addPage = () => {
    const id = newId();
    void queue
      .run('Add a page', (s) => [
        { op: 'addPage', page: { id, name: newPageName(s.canvas.pages), sections: [], frames: [], images: [] } },
      ])
      .then((done) => done && setPageId(id));
  };
  const removePage = async (id: string) => {
    const gone = canvas.pages.find((p) => p.id === id);
    if (!gone || canvas.pages.length < 2) return;
    const full = gone.frames.length + gone.images.length + gone.sections.length > 0;
    const sure =
      !full ||
      (await confirm({
        title: `Remove ${gone.name}?`,
        body: 'Its frames, sections and images go with it. ⌘Z brings them back.',
        confirmLabel: 'Remove page',
        danger: true,
      }));
    if (sure) void queue.run(`Remove ${gone.name}`, () => [{ op: 'removePage', id }]);
  };
  const renamePage = (id: string, value: string | null) => {
    box.current?.focus({ preventScroll: true });
    if (value === null) return;
    void queue.run('Rename the page', (s) => {
      const p = s.canvas.pages.find((x) => x.id === id);
      const name = p ? renameValue(value, p.name) : null;
      return name === null ? [] : [{ op: 'updatePage', id, name }];
    });
  };
  /** A row's menu: the canvas menu on what it selects; a row out of reach (hidden, locked) offers its way back. */
  const rowMenu = (e: React.MouseEvent, id: string) => {
    if (!page) return;
    const found = itemOf(page, id);
    if (!found) return;
    if (isSelectable(page, found.item)) {
      const ids = selected.includes(id) ? selected : [id];
      select(ids);
      openMenu(e, menuFor(ids));
      return;
    }
    const items: MenuItem[] = [{ label: 'Rename', onSelect: () => startRename(id, 'layers') }];
    if (found.item.hidden) items.push({ label: 'Show', onSelect: () => toggleFlag(id, 'hidden') });
    if (found.item.locked) items.push({ label: 'Unlock', onSelect: () => toggleFlag(id, 'locked') });
    openMenu(e, items);
  };

  const shownProof = review.proof ? canvas.proofs.find((p) => p.id === review.proof) : undefined;
  const { setProof } = review;
  const closeProof = useCallback(() => {
    setProof(null);
    box.current?.focus({ preventScroll: true });
  }, [setProof]);
  /** Attaches a proof to a board task, which gets a comment naming both captures once there is an after. */
  const attachToTask = async (id: string, taskId: string) => {
    const proof = canvas.proofs.find((p) => p.id === id);
    if (!proof) return;
    const { change, comment } = attachProof(proof, taskId, frameAt(proof.frame), componentOf(proof.frame, proof.path));
    if (!(await queue.run('Attach the proof to a task', () => [change]))) return;
    if (comment) onTaskComment(taskId, comment);
  };

  // The panels' and the toolbar's handlers keep their identity: those memoised children skip a pan's or a zoom's
  // renders.
  const layers = {
    onPage: useStable((id: string) => {
      setPageId(id);
      setRenaming(null);
      box.current?.focus({ preventScroll: true });
    }),
    onAddPage: useStable(addPage),
    onRemovePage: useStable((id: string) => void removePage(id)),
    onRenamePage: useStable(renamePage),
    onSelect: useStable(selectRow),
    onRenameStart: useStable((id: string) => startRename(id, 'layers')),
    onToggle: useStable(toggleFlag),
    onReorder: useStable(reorder),
    onMenu: useStable(rowMenu),
    onElementSelect: useStable((frameId: string, path: string) => {
      const frame = page?.frames.find((f) => f.id === frameId);
      if (!page || !frame) return;
      const live = liveFrame(root, frameId);
      if (!live) return notify.info('The page isn’t live yet', 'Wait for it to load, then click again.');
      if (isSelectable(page, frame)) select([frameId]);
      live.send({ type: 'selectPath', path });
    }),
    onElementHover: useStable((frameId: string, path: string | null) =>
      liveFrame(root, frameId)?.send(path === null ? { type: 'clearHover' } : { type: 'hoverPath', path }),
    ),
  };
  const toolbar = {
    onInteract: useStable(() => interactWith({ type: 'toggle' })),
    onZoom: useStable(zoom),
    onBackground: useStable(
      (next: Background) =>
        void queue.after(() => apply('Canvas background', [{ op: 'setBackground', background: next }])),
    ),
  };
  const inspector = {
    onAlign: useStable((edge: Parameters<typeof alignChanges>[3]) =>
      runAlign('Align', (p, picks) => alignChanges(p, picks, selected, edge)),
    ),
    onDistribute: useStable((axis: Parameters<typeof distributeChanges>[3]) =>
      runAlign('Distribute', (p, picks) => distributeChanges(p, picks, selected, axis)),
    ),
    onComment: useStable(() => element && review.startComment(element.frameId, element.facts)),
    onCaptureBefore: useStable(() => void review.captureBefore()),
    onCaptureAfter: useStable(() => void review.captureAfter()),
    onAsk: useStable((ask: string) => void review.askAbout(ask)),
    onBrowse: useStable((frame: Frame) => {
      const url = realUrl(server, frame.url);
      if (url && onBrowse) onBrowse(url, frame.name);
      else notify.info('The dev server’s address isn’t known yet', 'Start the server first.');
    }),
  };
  // A frame off screen draws no title row nor notice (its chrome), and only a live one hears the zoom: the others keep
  // their props through a pan and skip its renders.
  const chromeArea = {
    x: -CHROME_MARGIN,
    y: -CHROME_MARGIN,
    width: viewport.width + 2 * CHROME_MARGIN,
    height: viewport.height + 2 * CHROME_MARGIN,
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-2">
      {page && (
        <LayersPanel
          pages={canvas.pages}
          page={page}
          onPage={layers.onPage}
          onAddPage={layers.onAddPage}
          onRemovePage={layers.onRemovePage}
          onRenamePage={layers.onRenamePage}
          selected={selected}
          onSelect={layers.onSelect}
          renaming={renaming?.place === 'layers' ? renaming.id : null}
          onRenameStart={layers.onRenameStart}
          onRenameDone={finishRename}
          onToggle={layers.onToggle}
          onReorder={layers.onReorder}
          onMenu={layers.onMenu}
          trees={tree.trees}
          element={elementAt}
          onTree={tree.onFrame}
          onElementToggle={tree.onElement}
          onElementSelect={layers.onElementSelect}
          onElementHover={layers.onElementHover}
          proofs={proofRows}
          onOpenProof={review.setProof}
        />
      )}
      <div
        ref={box}
        tabIndex={0}
        role="application"
        aria-label="Design canvas"
        data-command-scope="design"
        className={`relative min-h-0 min-w-0 flex-1 touch-none overflow-hidden rounded-plate shadow-[inset_0_0_0_1px_var(--color-border)] outline-none select-none ${cursor}`}
        style={{ background: canvasColor(background) }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={() => {
          if (drag.current) onPointerCancel();
          else if (input.busy()) input.cancel();
        }}
        onPointerLeave={() => input.over(null)}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => e.code === 'Space' && setSpace(false)}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onDragOver={onDragOver}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDropping(false);
        }}
        onDrop={onDrop}
        onBlur={() => setSpace(false)}
      >
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})` }}
        >
          {sections.map((s) => (
            <SectionView
              key={s.id}
              section={s}
              camera={camera}
              overlay={overlay}
              ink={ink}
              labelTop={chrome.labels.get(s.id) ?? 0}
              renaming={renaming?.place === 'canvas' && renaming.id === s.id}
              onRename={onRenameItem}
            />
          ))}
          {images.map((i) => (
            <ImageRefView
              key={i.id}
              image={i}
              projectId={projectId}
              root={root}
              locked={page ? isLocked(page, i) : false}
            />
          ))}
          {shownFrames.map((f) => (
            <FrameView
              key={f.id}
              frame={f}
              projectId={projectId}
              root={root}
              src={frameSrc(server, root, f.url)}
              origin={origin}
              mounted={mounts.mounted.has(f.id)}
              retiring={mounts.retiring.has(f.id)}
              interact={!shields}
              mode={agentMode}
              anchors={review.anchorsOf(f.id)}
              onMessage={onFrameMessage}
              camera={intersects(rectToScreen(f, camera), chromeArea) || renaming?.id === f.id ? camera : null}
              zoom={mounts.mounted.has(f.id) ? camera.zoom : 1}
              picked={picks.has(f.id)}
              selected={selectedSet.has(f.id)}
              titleHidden={chrome.hidden.has(f.id)}
              font={font}
              locked={page ? isLocked(page, f) : false}
              renaming={renaming?.place === 'canvas' && renaming.id === f.id}
              onRename={onRenameItem}
              server={server}
              overlay={overlay}
              ink={ink}
              touched={onFrames.get(f.id) ?? null}
              onRestart={onStart}
              onEscape={leaveInteract}
              onRetired={onRetired}
            />
          ))}
        </div>

        <div ref={setOverlay} className="pointer-events-none absolute inset-0 overflow-hidden">
          {draft && (
            <div
              className="absolute border border-accent bg-accent/8"
              style={{ left: draft.x, top: draft.y, width: draft.width, height: draft.height }}
            />
          )}
          {!interact && (
            <div className="absolute inset-0 z-[5]">
              <SelectionView
                camera={camera}
                selected={selectedRects}
                twins={twinRects}
                hover={hovered ?? null}
                bounds={bounds}
                handles={mode !== 'move' && tool === 'move'}
              />
              {resizable && review.elementRect && (
                <ElementHandles
                  frame={resizable.frame}
                  rect={review.elementRect}
                  camera={camera}
                  target={resizable.target}
                />
              )}
              <Guides
                camera={camera}
                guides={input.preview.guides}
                distances={input.preview.distances}
                ghosts={input.preview.ghosts}
                marquee={input.preview.marquee}
              />
            </div>
          )}
          {sections.map((s) => {
            const p = touched.get(s.id);
            if (!p) return null;
            const presence = { ...p, flash: Date.now() - p.at < FLASH_MS };
            return <PresenceOutline key={`t-${s.id}`} rect={rectToScreen(s, camera)} presence={presence} />;
          })}
          {!interact && (
            <CommentPins
              pins={review.pins}
              camera={camera}
              open={review.thread}
              onOpen={(id) => review.setThread((open) => (open === id ? null : id))}
            />
          )}
        </div>

        {empty && (
          <EmptyCanvas
            projectId={projectId}
            root={root}
            server={server}
            config={config}
            onStart={onStart}
            onSaveConfig={onSaveConfig}
          />
        )}

        {dropping && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 z-10 rounded-plate bg-accent/5 shadow-[inset_0_0_0_2px_var(--color-accent)]"
          />
        )}
        {interact && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 z-10 rounded-plate shadow-[inset_0_0_0_2px_var(--color-accent)]"
          />
        )}

        <div data-canvas-ui>
          {review.composer && review.composerPoint && (
            <CommentComposer
              key={review.composer.key}
              projectId={projectId}
              root={root}
              at={worldToScreen(review.composerPoint, camera)}
              viewport={viewport}
              what={review.composer.facts.component ?? `<${review.composer.facts.tag}>`}
              element={{
                width: review.composer.facts.rect.width * camera.zoom,
                height: review.composer.facts.rect.height * camera.zoom,
              }}
              capture={review.composer.capture}
              captureError={review.composer.error}
              draft={review.composer.draft}
              onSend={(body) => {
                void review.sendComment(body);
                box.current?.focus({ preventScroll: true });
              }}
              onCancel={() => {
                review.cancelComment();
                box.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {review.comment && review.threadActions && (
            <CommentThread
              key={review.comment.id}
              projectId={projectId}
              root={root}
              comment={review.comment}
              number={canvas.comments.indexOf(review.comment) + 1}
              frame={frameAt(review.comment.frame)}
              gone={review.pins.some((p) => p.id === review.comment?.id && p.gone)}
              live={isLive(review.comment.frame)}
              at={(() => {
                const pin = review.pins.find((p) => p.id === review.comment?.id);
                if (pin) return pinScreen(pin, camera);
                const f = frameAt(review.comment.frame);
                return f ? worldToScreen({ x: f.x + f.width, y: f.y }, camera) : { x: 24, y: 24 };
              })()}
              viewport={viewport}
              element={
                review.comment.anchor && review.pins.some((p) => p.id === review.comment?.id)
                  ? {
                      width: review.comment.anchor.rect.width * camera.zoom,
                      height: review.comment.anchor.rect.height * camera.zoom,
                    }
                  : null
              }
              {...review.threadActions}
              onCaptureAfter={() => void review.threadActions?.onCaptureAfter()}
              onClose={() => {
                review.setThread(null);
                box.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {sheet && <ShortcutSheet onClose={closeSheet} />}
          {interact && (
            <div
              role="status"
              className="glass absolute bottom-14 left-1/2 z-20 flex h-7 max-w-[calc(100%-16px)] -translate-x-1/2 animate-lift items-center gap-2 rounded-full pr-1 pl-3 text-[12px] whitespace-nowrap glass-strong"
            >
              <span className="size-1.5 shrink-0 rounded-full bg-accent" />
              <span className="min-w-0 truncate font-medium">Interacting with the pages</span>
              <kbd className="shrink-0 rounded-chip px-1.5 font-sans text-[11px] text-faint shadow-[inset_0_0_0_1px_var(--color-border)]">
                {interactState.held && !interactState.sticky ? 'Release Z' : 'Esc'}
              </kbd>
            </div>
          )}
          {dropping && (
            <div
              role="status"
              className="glass absolute bottom-14 left-1/2 z-20 flex h-7 max-w-[calc(100%-16px)] -translate-x-1/2 animate-lift items-center gap-2 rounded-full px-3 text-[12px] font-medium whitespace-nowrap glass-strong"
            >
              Drop to add the images here
            </div>
          )}
          {tool === 'image' && pendingImage && (
            <div
              role="status"
              className="glass absolute bottom-14 left-1/2 z-20 flex h-7 max-w-[calc(100%-16px)] -translate-x-1/2 animate-lift items-center gap-2 rounded-full pr-1 pl-3 text-[12px] whitespace-nowrap glass-strong"
            >
              <span className="min-w-0 truncate" title={pendingImage.name}>
                Click to place <span className="font-medium">{pendingImage.name}</span>
              </span>
              <kbd className="shrink-0 rounded-chip px-1.5 font-sans text-[11px] text-faint shadow-[inset_0_0_0_1px_var(--color-border)]">
                Esc
              </kbd>
            </div>
          )}
          <ServerBar
            projectId={projectId}
            server={server}
            config={config}
            onStart={onStart}
            onStop={onStop}
            onSaveConfig={onSaveConfig}
            compact={viewport.width > 0 && viewport.width < NARROW}
          />
          <CanvasToolbar
            tool={tool}
            onTool={chooseTool}
            interact={interact}
            onInteract={toolbar.onInteract}
            zoom={camera.zoom}
            onZoom={toolbar.onZoom}
            background={background}
            onBackground={toolbar.onBackground}
            onPreviewBackground={setPreview}
            framePreset={framePreset}
            onFramePreset={setFramePreset}
            compact={viewport.width > 0 && viewport.width < NARROW}
          />
          {reviewing && (
            <ReviewBar
              key={reviewing.ask.id}
              ask={reviewing.ask}
              who={reviewing.who}
              agent={reviewing.agent}
              bot={reviewing.bot}
              canvas={canvas}
              top={barPlace.top}
              compact={barPlace.compact}
              commenting={review.commenting}
              flush={async () => {
                await queue.after(async () => null);
                return (queue.state() ?? stateRef.current).canvas;
              }}
              onFitSection={(id) => focus && showInFocus(focus.page, [id])}
              onOpenComment={(id) => {
                const c = canvas.comments.find((x) => x.id === id);
                const holder = c && canvas.pages.find((p) => p.frames.some((f) => f.id === c.frame));
                if (!c || !holder) return;
                showInFocus(holder.id, [c.frame]);
                review.setThread(id);
              }}
              onClose={() => {
                closeReview(reviewing.ask.id);
                box.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {offered && offered.ask.body.kind === 'review' && (
            <button
              type="button"
              title={`${offered.who} asks for a review: open it`}
              className="glass absolute left-1/2 z-20 flex h-7 max-w-[min(420px,calc(100%-16px))] -translate-x-1/2 press animate-lift cursor-default items-center gap-2 rounded-full pr-3 pl-2.5 text-[12px] whitespace-nowrap glass-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              style={{ top: reviewBarPlace(viewport.width, serverBar, 420).top }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                const body = offered.ask.body;
                if (body.kind !== 'review') return;
                openReview({
                  askId: offered.ask.id,
                  projectId: offered.ask.projectId,
                  root,
                  page: body.page,
                  sections: body.sections,
                });
              }}
            >
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
              <span className="min-w-0 truncate">
                <span className="font-medium">Review asked</span>
                <span className="text-muted"> · {offered.ask.title}</span>
              </span>
            </button>
          )}
          {shownProof && (
            <ProofView
              key={shownProof.id}
              projectId={projectId}
              root={root}
              proof={shownProof}
              label={proofLabel(shownProof, frameAt(shownProof.frame), componentOf(shownProof.frame, shownProof.path))}
              tasks={tasks}
              allTasks={allTasks}
              taskKey={taskKey}
              onAttach={(taskId) => void attachToTask(shownProof.id, taskId)}
              onClose={closeProof}
            />
          )}
        </div>
      </div>
      {page && (
        <Inspector
          projectId={projectId}
          root={root}
          page={page}
          picks={canvas.picks}
          comments={canvas.comments}
          proofs={canvas.proofs}
          server={server}
          selected={selected}
          element={element}
          run={run}
          newId={newId}
          units={units}
          onAlign={inspector.onAlign}
          onDistribute={inspector.onDistribute}
          onClearElement={clearElement}
          onComment={inspector.onComment}
          onOpenComment={review.setThread}
          onCaptureBefore={inspector.onCaptureBefore}
          onCaptureAfter={inspector.onCaptureAfter}
          onAsk={inspector.onAsk}
          onBrowse={onBrowse ? inspector.onBrowse : null}
        />
      )}
    </div>
  );
}
