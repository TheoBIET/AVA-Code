import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { type CommandId, useCommand } from '@/lib/commands';
import { authorColor, useTouched } from '@/lib/design/activity';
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
import { frameOrigin, frameSrc } from '@/lib/design/frameUrl';
import {
  type Camera,
  fitCamera,
  type Point,
  type Rect,
  rectFromPoints,
  rectToScreen,
  rectToWorld,
  screenToWorld,
  unionRect,
  wheelZoomFactor,
  zoomAt,
} from '@/lib/design/geometry';
import { pickLive } from '@/lib/design/liveFrames';
import { planMounts } from '@/lib/design/mounts';
import {
  alignChanges,
  distributeChanges,
  itemsLabel,
  pruneIds,
  type Selection,
  selectionBounds,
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

import { CanvasToolbar, type Tool, type ZoomAction } from './CanvasToolbar';
import { EmptyCanvas } from './EmptyCanvas';
import { FrameView } from './FrameView';
import { Guides } from './Guides';
import { ImageRefView } from './ImageRefView';
import { SectionView } from './SectionView';
import { AlignStrip, SelectionView } from './SelectionView';
import { ServerBar } from './ServerBar';
import { ShortcutSheet } from './ShortcutSheet';
import { useCanvasCommands } from './useCanvasCommands';
import { useCanvasInput } from './useCanvasInput';

/** Each root's camera, kept for the session so coming back shows the same place. */
const cameras = new Map<string, Camera>();

/** How far a press moves before it is a drag, in pixels. */
const DRAG_SLOP = 3;
/** How long the camera must be still before frames come into view load their page. */
const SETTLE_MS = 200;
/** The most pages loaded at once, the ones being captured on their way out included. */
const LIVE_MAX = 6;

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

/** A section's name sits 20 px above it, and 18 px above its first frame's title row (22 px above the frame). */
function sectionLabelTop(section: Section, frames: Frame[], camera: Camera): number {
  const top = section.y * camera.zoom + camera.y - 20;
  const titles = frames.filter((f) => f.section === section.id).map((f) => f.y * camera.zoom + camera.y - 22 - 18);
  return Math.min(top, ...titles);
}

const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 8);

export type CanvasProps = {
  projectId: string;
  state: CanvasState;
  server: ServerStatus | null;
  config: DesignServerConfig | null;
  /** The view is on screen (its commands act only then). */
  visible: boolean;
  apply: (label: string, changes: Change[]) => Promise<CanvasState | null>;
  undo: () => void;
  redo: () => void;
  addFrame: (spec: NewFrame) => Promise<string[]>;
  onStart: () => void;
  onStop: () => void;
  onSaveConfig: (config: DesignServerConfig) => void;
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
}: CanvasProps) {
  const { root, canvas } = state;
  const box = useRef<HTMLDivElement>(null);
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  const [camera, setCamera] = useState<Camera>(() => cameras.get(root) ?? { x: 0, y: 0, zoom: 1 });
  const cameraRef = useRef(camera);
  const needsFit = useRef(!cameras.has(root));
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [tool, setTool] = useState<Tool>('move');
  const [interact, setInteract] = useState(false);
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

  // Task 12 adds the pages panel; until then the first page is shown.
  const page = canvas.pages[0];
  const [selection, setSelection] = useState<Selection>({ page: '', ids: [] });
  // What is selected and still there (an undo or an agent may have taken it away).
  const selected = useMemo(
    () => (page && selection.page === page.id ? pruneIds(page, selection.ids) : []),
    [page, selection],
  );
  const select = useCallback((ids: string[]) => setSelection({ page: page?.id ?? '', ids }), [page?.id]);
  // Edits one after another, each built from the newest canvas (the last answer may not be shown yet).
  const stateRef = useRef(state);
  stateRef.current = state;
  const queue = useMemo(() => new EditQueue(apply, () => stateRef.current), [apply]);
  const pageId = page?.id;
  const run = useCallback<RunEdit>(
    (label, build) =>
      queue.run(label, (s) => {
        const p = s.canvas.pages.find((x) => x.id === pageId) ?? s.canvas.pages[0];
        return p ? build(p, s.canvas.picks) : [];
      }),
    [queue, pageId],
  );
  const [sheet, setSheet] = useState(false);
  const closeSheet = useCallback(() => setSheet(false), []);
  const input = useCanvasInput({ page, camera, selected, select, run, newId });
  useCanvasCommands({
    visible,
    page,
    selected,
    select,
    run,
    undo,
    redo,
    canUndo: state.canUndo,
    canRedo: state.canRedo,
    newId,
    onShortcuts: () => setSheet((open) => !open),
  });
  const background: Background = preview ?? canvas.background;
  const ink = useMemo(() => canvasInk(background), [background]);

  useLayoutEffect(() => {
    cameraRef.current = camera;
    cameras.set(root, camera);
  }, [camera, root]);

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

  // The Design view shown: keys go to the canvas.
  useEffect(() => {
    if (visible) box.current?.focus({ preventScroll: true });
  }, [visible]);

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
        setCamera({ x: viewport.width / 2, y: viewport.height / 2, zoom: 1 });
        return;
      }
      setCamera(fitCamera(bounds, viewport, 80, maxZoom));
    },
    [page, viewport],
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
        setCamera((c) => zoomAt(c, centre, stepZoom(c.zoom, action) / c.zoom));
      } else if (action === 'actual') {
        setCamera((c) => zoomAt(c, centre, 1 / c.zoom));
      } else {
        // To the selection, or everything when nothing is selected.
        const bounds = action === 'selection' && page ? selectionBounds(page, selected) : null;
        if (bounds && viewport.width > 0) setCamera(fitCamera(bounds, viewport, 80));
        else fitAll();
      }
    },
    [viewport, fitAll, page, selected],
  );

  const chooseTool = useCallback((next: Tool) => {
    setTool(next);
    box.current?.focus({ preventScroll: true });
  }, []);

  /** Escape: back to the move tool, then out of interact mode, then nothing selected. */
  const escape = useCallback(() => {
    if (tool !== 'move') setTool('move');
    else if (interact) setInteract(false);
    else select([]);
  }, [tool, interact, select]);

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
    // Comments and images come with their tasks.
    if (tool !== 'move') return;
    // A notice's button over a frame keeps its click.
    if (e.target instanceof Element && e.target.closest('button, a, input')) return;
    setSheet(false);
    if (input.down(e, at)) container.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) {
      // No button down any more (the release was lost): the gesture ends where it was, unkept.
      if (input.busy() && e.buttons === 0) input.cancel();
      else if (input.busy()) input.move(e, local(e));
      else if (tool === 'move' && !space && e.buttons === 0) input.over(e.target);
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
      await apply('Add a section', [sectionChange(page, world, newId())]);
      return;
    }
    await addFrame(moved ? drawFrame(page, world) : clickFrame(page, framePreset, screenToWorld(d.from, camera)));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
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
    setDraft(null);
    setPanning(false);
    input.cancel();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.code !== 'Space' || e.target !== e.currentTarget) return;
    e.preventDefault();
    if (!e.repeat) setSpace(true);
  };

  // Frames: those `pickLive` keeps once the camera has been still a moment hold a live page, never more than
  // `LIVE_MAX` counting the ones still being captured; the server must run and serve this root.
  const frames = useMemo(() => (page ? page.frames.filter((f) => !f.hidden) : []), [page]);
  const [settled, setSettled] = useState(camera);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(camera), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [camera]);
  const serving = frameSrc(server, root, '/') !== null;
  const wanted = useMemo(() => {
    if (viewport.width === 0 || !serving) return new Set<string>();
    return pickLive(frames, settled, viewport, { max: LIVE_MAX });
  }, [frames, settled, viewport, serving]);
  const [mounts, setMounts] = useState<{ mounted: Set<string>; retiring: Set<string> }>(() => ({
    mounted: new Set(),
    retiring: new Set(),
  }));
  useEffect(() => {
    setMounts((m) => {
      // No server: nothing to capture, every page goes at once.
      if (!serving) return m.mounted.size === 0 ? m : { mounted: new Set(), retiring: new Set() };
      const shown = new Set(frames.map((f) => f.id));
      const mounted = new Set([...m.mounted].filter((id) => shown.has(id)));
      const retiring = new Set([...m.retiring].filter((id) => mounted.has(id)));
      const plan = planMounts(mounted, wanted, retiring, LIVE_MAX);
      const changed =
        mounted.size !== m.mounted.size || plan.mount.length + plan.retire.length + plan.revive.length > 0;
      if (!changed) return m;
      for (const id of plan.mount) mounted.add(id);
      for (const id of plan.retire) retiring.add(id);
      for (const id of plan.revive) retiring.delete(id);
      return { mounted, retiring };
    });
  }, [wanted, frames, serving, mounts]);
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
  const leaveInteract = useCallback(() => setInteract(false), []);
  const origin = frameOrigin(server);
  const picks = useMemo(() => new Set(Object.values(canvas.picks)), [canvas.picks]);
  const touched = useTouched(state.file);
  // Items at the place a gesture shows them, until it is kept.
  const { boxes } = input.preview;
  const placed = <T extends Frame | Section | ImageRef>(item: T): T => {
    const b = boxes[item.id];
    return b ? { ...item, ...b } : item;
  };
  const previewing = Object.keys(boxes).length > 0;
  const shownFrames = previewing ? frames.map(placed) : frames;
  const sections = page ? page.sections.filter((s) => !s.hidden).map(placed) : [];
  const images = page ? page.images.filter((i) => !i.hidden).map(placed) : [];
  const empty = frames.length === 0;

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
    tool === 'move' && !mode && input.hover && !selected.includes(input.hover) ? shownById.get(input.hover) : null;
  const units = page ? new Set(selected.map((id) => groupOf(page, id)[0])).size : 0;
  const runAlign = (verb: string, build: (p: Page, picks: Record<string, string>) => Change[]) => {
    if (page) void run(`${verb} ${itemsLabel(page, selected)}`, build);
  };
  const shields = !interact || panning || space;

  let cursor = '';
  if (panning) cursor = 'cursor-grabbing';
  else if (space || tool === 'hand') cursor = 'cursor-grab';
  else if (tool === 'frame' || tool === 'section') cursor = 'cursor-crosshair';

  return (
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
            labelTop={sectionLabelTop(s, shownFrames, camera)}
          />
        ))}
        {images.map((i) => (
          <ImageRefView key={i.id} image={i} projectId={projectId} root={root} />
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
            camera={camera}
            picked={picks.has(f.id)}
            server={server}
            overlay={overlay}
            ink={ink}
            touched={touched.get(f.id) ?? null}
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
        <div className="absolute inset-0 z-[5]">
          <SelectionView
            camera={camera}
            selected={selectedRects}
            twins={twinRects}
            hover={hovered ?? null}
            bounds={bounds}
            handles={mode !== 'move' && tool === 'move'}
          />
          <Guides
            camera={camera}
            guides={input.preview.guides}
            distances={input.preview.distances}
            ghosts={input.preview.ghosts}
            marquee={input.preview.marquee}
          />
          {page && bounds && units >= 2 && !mode && !input.preview.marquee && tool === 'move' && (
            <AlignStrip
              bounds={bounds}
              camera={camera}
              canDistribute={units >= 3}
              onAlign={(edge) => runAlign('Align', (p, picks) => alignChanges(p, picks, selected, edge))}
              onDistribute={(axis) => runAlign('Distribute', (p, picks) => distributeChanges(p, picks, selected, axis))}
            />
          )}
        </div>
        {sections.map((s) => {
          const p = touched.get(s.id);
          if (!p) return null;
          const r = rectToScreen(s, camera);
          return (
            <div
              key={`t-${s.id}`}
              className="absolute rounded-[3px]"
              style={{
                left: r.x,
                top: r.y,
                width: r.width,
                height: r.height,
                outline: `2px solid ${authorColor(p.author)}`,
              }}
            />
          );
        })}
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

      <div data-canvas-ui>
        {sheet && <ShortcutSheet onClose={closeSheet} />}
        <ServerBar
          projectId={projectId}
          server={server}
          config={config}
          onStart={onStart}
          onStop={onStop}
          onSaveConfig={onSaveConfig}
        />
        <CanvasToolbar
          tool={tool}
          onTool={chooseTool}
          interact={interact}
          onInteract={setInteract}
          zoom={camera.zoom}
          onZoom={zoom}
          background={background}
          onBackground={(next) => void apply('Canvas background', [{ op: 'setBackground', background: next }])}
          onPreviewBackground={setPreview}
          framePreset={framePreset}
          onFramePreset={setFramePreset}
        />
      </div>
    </div>
  );
}
