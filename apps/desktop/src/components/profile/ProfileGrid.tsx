import { EyeIcon, EyeSlashIcon, MinusIcon, SlidersHorizontalIcon, StackIcon } from '@getnothing/icons';
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type { Profile, ProfileBlock } from '@/lib/api';
import { ownWidth, shownColumns, shownSizes, shownWidth, unitOf } from '@/lib/pageGrid';
import { BLOCKS, MAX_STACK, isBare, isCardless } from '@/lib/profile';

import { reducesMotion } from '../Motion';
import { IconButton } from '../ui';
import { SizeGlyph } from './ProfileKit';

/** The grid's rhythm: a row unit, the gap, and what a block of height 1 is (two units and the gap between). */
const UNIT = 68;
const GAP = 12;
const STEP = 2 * UNIT + 2 * GAP;
/** A section title's own height, its text and a little room under it: the first row when one opens the grid. */
const TITLE_ROW = 30;
const LONG_PRESS = 520;

export const CARD: Record<Profile['cards'], string> = {
  outline: 'border border-border bg-panel',
  filled: 'border border-transparent bg-hover/70',
  plain: 'border border-transparent',
};

/** A tile's padding: none for a bare kind, tighter for a monitoring block (a dashboard's panels sit close). */
function paddingOf(kind: ProfileBlock['kind']): string {
  if (isBare(kind)) return '';
  return kind.startsWith('metric') ? 'p-3' : 'p-4';
}

/** A tile's corner: the same on the page, in the gallery and in a stack. */
export const RADIUS = 'rounded-2xl';

type Props = {
  /** The columns wanted (2 to 6, or a page's finer 12 or 24); fewer when the grid is narrow. */
  columns: number;
  cards: Profile['cards'];
  className?: string;
  blocks: ProfileBlock[];
  editing: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onReorder: (blocks: ProfileBlock[]) => void;
  onUpdate: (id: string, patch: Partial<ProfileBlock>) => void;
  onRemove: (block: ProfileBlock) => void;
  /** A block dropped onto another: they become a stack (or it joins one), in the order the drag left. */
  onStack: (draggedId: string, targetId: string, order: ProfileBlock[]) => void;
  onSettings: (block: ProfileBlock) => void;
  /** A long press on a block, outside edit mode. */
  onLongPress: () => void;
  /** A right click on a block: its menu. */
  onMenu?: (event: ReactMouseEvent, block: ProfileBlock) => void;
  render: (block: ProfileBlock, selected: boolean) => ReactNode;
};

/** How many columns show: the chosen number, fewer when the page is narrow (`lib/pageGrid.ts`). */
function useColumns(wanted: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(wanted);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      setColumns(shownColumns(wanted, width, GAP));
      setHeight(entry?.contentRect.height ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [wanted]);
  return { ref, columns, height };
}

type Drag = { id: string; width: number; height: number; x: number; y: number };

/**
 * The page's grid. In view mode it is plain CSS grid. In edit mode, as on an iPhone's home screen, the cells show,
 * blocks jiggle a little, a block is picked up by pressing on it and the others make way (the order is what is saved;
 * the grid packs the blocks), and the corner of the selected one resizes it to the sizes its widget supports.
 */
export function ProfileGrid(props: Props) {
  const { cards, blocks, editing, selected, onSelect, onReorder, onUpdate, onRemove, onSettings, render } = props;
  const { ref, columns, height } = useColumns(props.columns);
  // While a block is dragged, the order shown follows the pointer; it is saved on drop.
  const [order, setOrder] = useState<ProfileBlock[] | null>(null);
  const orderRef = useRef<ProfileBlock[] | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [resizing, setResizing] = useState<{ id: string; label: string } | null>(null);
  const els = useRef(new Map<string, HTMLDivElement>());
  const ghost = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, { x: number; y: number }>());
  const stop = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  // The block a dragged one would stack onto, if dropped now.
  const [merge, setMerge] = useState<string | null>(null);
  const live = useRef({
    blocks,
    columns,
    wanted: props.columns,
    onReorder,
    onUpdate,
    onSelect,
    onStack: props.onStack,
    onLongPress: props.onLongPress,
  });
  live.current = {
    blocks,
    columns,
    wanted: props.columns,
    onReorder,
    onUpdate,
    onSelect,
    onStack: props.onStack,
    onLongPress: props.onLongPress,
  };

  const list = (order ?? blocks).filter((b) => editing || !b.hidden);

  // Blocks that move because another was dropped, resized or removed glide to their new place.
  useLayoutEffect(() => {
    const next = new Map<string, { x: number; y: number }>();
    for (const [id, el] of els.current) {
      const at = { x: el.offsetLeft, y: el.offsetTop };
      next.set(id, at);
      const before = positions.current.get(id);
      if (!before || !editing || id === drag?.id || reducesMotion()) continue;
      const dx = before.x - at.x;
      const dy = before.y - at.y;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1)
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], {
          duration: 240,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        });
    }
    positions.current = next;
  });

  useEffect(() => () => stop.current?.(), []);

  function setOrderBoth(next: ProfileBlock[] | null) {
    orderRef.current = next;
    setOrder(next);
  }

  /** Follows one pointer gesture on the window until it ends; `move` runs once it passes the threshold. */
  function track(
    start: React.PointerEvent,
    handlers: {
      begin: () => void;
      move: (e: PointerEvent, dx: number, dy: number) => void;
      end: (e: PointerEvent | null, moved: boolean) => void;
    },
  ) {
    stop.current?.();
    const x0 = start.clientX;
    const y0 = start.clientY;
    let moved = false;
    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - x0;
      const dy = e.clientY - y0;
      if (!moved) {
        if (Math.hypot(dx, dy) < 5) return;
        moved = true;
        handlers.begin();
      }
      handlers.move(e, dx, dy);
    };
    const finish = (e: PointerEvent | null) => {
      cleanup();
      handlers.end(e, moved);
      if (moved) {
        suppressClick.current = true;
        setTimeout(() => (suppressClick.current = false), 0);
      }
    };
    const onUp = (e: PointerEvent) => finish(e);
    const onCancel = () => finish(null);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && finish(null);
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      stop.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    stop.current = () => {
      cleanup();
      handlers.end(null, moved);
    };
  }

  function press(e: React.PointerEvent<HTMLDivElement>, block: ProfileBlock) {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest('[data-no-drag]'))) return;
    const el = e.currentTarget;
    if (!editing) {
      // A long press on a block turns the page to edit mode, as on a home screen.
      const timer = setTimeout(() => live.current.onLongPress(), LONG_PRESS);
      track(e, {
        begin: () => clearTimeout(timer),
        move: () => {},
        end: () => clearTimeout(timer),
      });
      return;
    }
    let scroller: HTMLElement | null = null;
    let raf = 0;
    let last = { x: e.clientX, y: e.clientY };
    const off = { x: e.clientX - el.getBoundingClientRect().left, y: e.clientY - el.getBoundingClientRect().top };
    const grid = ref.current;
    if (!grid) return;

    let mergeId: string | null = null;
    const setMergeBoth = (id: string | null) => {
      if (mergeId === id) return;
      mergeId = id;
      setMerge(id);
    };
    let swapTimer: ReturnType<typeof setTimeout> | undefined;
    let swapFor: string | null = null;

    /** The block under the pointer, and whether the pointer is in its middle (stack) or near its edges (swap). */
    const under = () => {
      const current = orderRef.current ?? [];
      const box = grid.getBoundingClientRect();
      const px = last.x - box.left;
      const py = last.y - box.top;
      for (const b of current) {
        if (b.id === block.id) continue;
        const t = els.current.get(b.id);
        if (!t) continue;
        const rx = (px - t.offsetLeft) / t.offsetWidth;
        const ry = (py - t.offsetTop) / t.offsetHeight;
        if (rx < 0 || rx >= 1 || ry < 0 || ry >= 1) continue;
        const room = b.kind === 'stack' ? b.items.length : 1;
        const coming = block.kind === 'stack' ? block.items.length : 1;
        const canStack = block.kind !== 'heading' && b.kind !== 'heading' && room + coming <= MAX_STACK;
        const middle = rx > 0.24 && rx < 0.76 && ry > 0.24 && ry < 0.76;
        return { target: b, middle: middle && canStack, px, py };
      }
      return { target: null, middle: false, px, py };
    };

    const moveTo = (targetId: string | null, toEnd: boolean) => {
      const current = orderRef.current;
      if (!current) return;
      const from = current.findIndex((b) => b.id === block.id);
      const to = toEnd ? current.length - 1 : current.findIndex((b) => b.id === targetId);
      if (to < 0 || from === to) return;
      const next = [...current];
      const [moved] = next.splice(from, 1);
      if (moved) next.splice(to, 0, moved);
      setOrderBoth(next);
    };

    /**
     * Where the pointer is decides: in the middle of a widget, dropping stacks the two (as on an iPhone); near its
     * edges, after a short rest, the widgets swap; past the last one, the block goes to the end.
     */
    const hover = () => {
      const { target, middle, py } = under();
      if (target && middle) {
        clearTimeout(swapTimer);
        swapFor = null;
        setMergeBoth(target.id);
        return;
      }
      setMergeBoth(null);
      if (target) {
        if (swapFor === target.id) return;
        clearTimeout(swapTimer);
        swapFor = target.id;
        swapTimer = setTimeout(() => {
          swapFor = null;
          const now = under();
          if (now.target?.id === target.id && !now.middle) moveTo(target.id, false);
        }, 140);
        return;
      }
      clearTimeout(swapTimer);
      swapFor = null;
      const current = orderRef.current ?? [];
      const lastEl = els.current.get(current.filter((b) => b.id !== block.id).at(-1)?.id ?? '');
      if (lastEl && py > lastEl.offsetTop + lastEl.offsetHeight) moveTo(null, true);
    };

    const scrollLoop = () => {
      if (scroller) {
        const r = scroller.getBoundingClientRect();
        const edge = 72;
        let speed = 0;
        if (last.y < r.top + edge) speed = -Math.ceil((r.top + edge - last.y) / 6);
        else if (last.y > r.bottom - edge) speed = Math.ceil((last.y - (r.bottom - edge)) / 6);
        if (speed !== 0) {
          scroller.scrollTop += speed;
          hover();
        }
      }
      raf = requestAnimationFrame(scrollLoop);
    };

    track(e, {
      begin: () => {
        const r = el.getBoundingClientRect();
        scroller = grid.closest<HTMLElement>('[data-scroll]');
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
        setOrderBoth([...live.current.blocks]);
        live.current.onSelect(null);
        setDrag({ id: block.id, width: r.width, height: r.height, x: r.left, y: r.top });
        raf = requestAnimationFrame(scrollLoop);
      },
      move: (ev) => {
        last = { x: ev.clientX, y: ev.clientY };
        placeGhost(ev.clientX, ev.clientY);
        hover();
      },
      end: (ev, moved) => {
        cancelAnimationFrame(raf);
        clearTimeout(swapTimer);
        const final = orderRef.current;
        if (moved && ev && final && mergeId) live.current.onStack(block.id, mergeId, final);
        else if (moved && ev && final && final.some((b, i) => b.id !== live.current.blocks[i]?.id))
          live.current.onReorder(final);
        setMergeBoth(null);
        setOrderBoth(null);
        setDrag(null);
      },
    });

    function placeGhost(x: number, y: number) {
      const g = ghost.current;
      if (g) g.style.transform = `translate(${x - off.x}px, ${y - off.y}px) scale(1.03)`;
    }
  }

  function startResize(e: React.PointerEvent, block: ProfileBlock) {
    e.stopPropagation();
    e.preventDefault();
    const el = els.current.get(block.id);
    const grid = ref.current;
    if (!el || !grid || e.button !== 0) return;
    const cols = live.current.columns;
    const colW = (grid.clientWidth - GAP * (cols - 1)) / cols;
    const w0 = el.offsetWidth;
    const h0 = el.offsetHeight;
    const wanted = live.current.wanted;
    const allowed = shownSizes(block.kind, wanted, cols);
    track(e, {
      begin: () => {
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'nwse-resize';
      },
      move: (_ev, dx, dy) => {
        const fw = (w0 + dx + GAP) / (colW + GAP);
        const fh = (h0 + dy + GAP) / STEP;
        let best = allowed[0];
        let bestD = Infinity;
        for (const s of allowed) {
          const d = (s.w - fw) ** 2 + (s.h - fh) ** 2;
          if (d < bestD) {
            bestD = d;
            best = s;
          }
        }
        if (!best) return;
        setResizing({ id: block.id, label: `${best.w} × ${best.h}` });
        const now = live.current.blocks.find((b) => b.id === block.id);
        const w = ownWidth(best.w, wanted, cols);
        if (now && (now.w !== w || now.h !== best.h)) live.current.onUpdate(block.id, { w, h: best.h });
      },
      end: () => setResizing(null),
    });
  }

  // A section title at the very top, across the grid, takes only its text's height: no empty band above it.
  const first = list[0];
  const titled = !editing && first?.kind === 'heading' && shownWidth(first.w, props.columns, columns) === columns;

  // One spare row of cells below the blocks: room to drop one at the end.
  const rows = Math.max(1, Math.ceil((height + GAP) / STEP) + (editing ? 1 : 0));
  const draggedBlock = drag ? blocks.find((b) => b.id === drag.id) : undefined;

  return (
    <div
      ref={ref}
      className={`relative grid min-w-0 grid-flow-row-dense ${props.className ?? ''}`}
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gridTemplateRows: titled ? `${TITLE_ROW}px` : undefined,
        gridAutoRows: `${UNIT}px`,
        gap: GAP,
      }}
    >
      {editing && (
        // The cells of the grid, as slots on a home screen: where a block can land.
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 grid animate-fade"
          style={{
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gridAutoRows: `${STEP - GAP}px`,
            gap: GAP,
          }}
        >
          {Array.from({ length: columns * rows }, (_, i) => (
            <span key={i} className={`${RADIUS} border border-dashed border-border bg-hover/30`} />
          ))}
        </div>
      )}
      {list.map((block, index) => {
        const sizes = shownSizes(block.kind, props.columns, columns);
        const w = shownWidth(block.w, props.columns, columns);
        const rowSpan = block.kind === 'heading' ? 1 : block.h * 2;
        const isSelected = editing && selected === block.id;
        const isDragged = drag?.id === block.id;
        const isTarget = merge === block.id;
        const spec = BLOCKS[block.kind];
        const label = block.title ?? spec.label;
        let ring = '';
        if (isTarget) ring = 'ring-2 ring-accent ring-offset-2 ring-offset-panel';
        else if (isSelected) ring = 'ring-2 ring-accent';
        else if (editing) ring = 'hover:ring-1 hover:ring-border-strong';
        return (
          <div
            key={block.id}
            data-block={block.id}
            ref={(el) => {
              if (el) els.current.set(block.id, el);
              else els.current.delete(block.id);
            }}
            onPointerDown={(e) => press(e, block)}
            onClickCapture={(e) => {
              if (suppressClick.current) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            onClick={editing ? () => onSelect(isSelected ? null : block.id) : undefined}
            onContextMenu={props.onMenu ? (e) => props.onMenu?.(e, block) : undefined}
            style={{
              gridColumn: `span ${w}`,
              gridRow: `span ${rowSpan}`,
              animationDelay: editing ? `${-((index * 83) % 260)}ms` : undefined,
            }}
            className={`group/block relative min-w-0 ${RADIUS} transition-[box-shadow,opacity,background-color,border-color,scale] duration-150 ease-[var(--ease-out-soft)] ${
              editing ? '' : 'animate-enter'
            } ${isCardless(block.kind) ? '' : CARD[cards]} ${
              !editing && !isCardless(block.kind) && cards === 'outline' ? 'hover:border-border-strong' : ''
            } ${jiggle(editing && !isSelected && !isDragged && !drag, index)} ${editing ? 'cursor-grab touch-none' : ''} ${ring} ${
              isTarget ? 'scale-[1.03]' : ''
            } ${isDragged ? 'z-0 border-dashed !border-accent/50 !bg-accent/5 ring-0' : ''} ${
              block.hidden && !isDragged ? 'opacity-45' : ''
            }`}
          >
            <div
              className={`h-full overflow-hidden ${RADIUS} ${paddingOf(block.kind)} ${block.kind === 'heading' ? 'px-1' : ''} ${
                editing ? 'pointer-events-none select-none' : ''
              } ${isDragged ? 'invisible' : ''}`}
            >
              {render(block, isSelected)}
            </div>
            {isTarget && draggedBlock && (
              <span className="pointer-events-none absolute inset-x-0 -top-3.5 z-[60] flex justify-center">
                <span className="flex animate-pop items-center gap-1.5 rounded-full bg-foreground px-2.5 py-1 text-xs font-medium text-panel">
                  <StackIcon className="size-3.5" />
                  {block.kind === 'stack' ? 'Add to the stack' : 'Make a stack'}
                </span>
              </span>
            )}
            {editing && !isDragged && !drag && (
              <>
                <button
                  type="button"
                  data-no-drag
                  aria-label={`Remove ${label}`}
                  title={`Remove ${label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(block);
                  }}
                  className="absolute -top-2.5 -left-2.5 z-10 grid size-6 animate-pop place-items-center rounded-full border border-border-strong bg-panel text-foreground shadow-[0_2px_6px_rgb(0_0_0/0.18)] transition-[scale,background-color,color] duration-100 hover:scale-110 hover:bg-danger hover:text-white active:scale-95"
                >
                  <MinusIcon className="size-3.5" variant="bold" />
                </button>
                {block.kind === 'stack' && (
                  <span className="pointer-events-none absolute top-2 right-2 z-10 flex items-center gap-1 rounded-full bg-panel/90 px-1.5 py-0.5 text-[11px] font-medium text-muted tabular-nums">
                    <StackIcon className="size-3" />
                    {block.items.length}
                  </span>
                )}
                {block.hidden && (
                  <span className="absolute bottom-2 left-2 z-10 rounded-md bg-panel px-1.5 py-0.5 text-[11px] text-muted">
                    Hidden
                  </span>
                )}
                {isSelected && (
                  <>
                    <div
                      data-no-drag
                      className="absolute -bottom-[18px] left-1/2 z-20 flex -translate-x-1/2 animate-pop items-center gap-0.5 rounded-xl border border-border-strong bg-panel p-0.5 shadow-[0_8px_24px_rgb(0_0_0/0.18)]"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {block.kind !== 'heading' &&
                        sizes.map((s) => (
                          <SizeButton
                            key={`${s.w}x${s.h}`}
                            w={s.w}
                            h={s.h}
                            unit={columns === props.columns ? unitOf(columns) : 1}
                            active={w === s.w && block.h === s.h}
                            onClick={() => onUpdate(block.id, { w: ownWidth(s.w, props.columns, columns), h: s.h })}
                          />
                        ))}
                      {block.kind !== 'heading' && <span className="mx-0.5 h-4 w-px bg-border" />}
                      <IconButton
                        size="sm"
                        label={block.hidden ? 'Show' : 'Hide'}
                        onClick={() => onUpdate(block.id, { hidden: !block.hidden })}
                      >
                        {block.hidden ? <EyeIcon className="size-3.5" /> : <EyeSlashIcon className="size-3.5" />}
                      </IconButton>
                      <IconButton
                        size="sm"
                        label={block.kind === 'stack' ? 'Edit the stack' : 'Settings'}
                        onClick={() => onSettings(block)}
                      >
                        {block.kind === 'stack' ? (
                          <StackIcon className="size-3.5" />
                        ) : (
                          <SlidersHorizontalIcon className="size-3.5" />
                        )}
                      </IconButton>
                    </div>
                    {block.kind !== 'heading' && sizes.length > 1 && (
                      <span
                        data-no-drag
                        role="slider"
                        aria-label="Resize"
                        aria-valuetext={`${w} by ${block.h}`}
                        aria-valuenow={w * block.h}
                        tabIndex={0}
                        onPointerDown={(e) => startResize(e, block)}
                        onClick={(e) => e.stopPropagation()}
                        className="absolute -right-2 -bottom-2 z-10 grid size-5 cursor-nwse-resize touch-none place-items-center rounded-full border-2 border-accent bg-panel transition-transform duration-100 hover:scale-110"
                      >
                        <span className="size-1.5 rounded-full bg-accent" />
                      </span>
                    )}
                    {resizing?.id === block.id && (
                      <span className="absolute top-2 right-2 z-10 rounded-md bg-foreground px-1.5 py-0.5 text-[11px] font-medium text-panel tabular-nums">
                        {resizing.label}
                      </span>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        );
      })}
      {drag && draggedBlock && (
        <div
          ref={(g) => {
            ghost.current = g;
            if (g) g.style.transform = `translate(${drag.x}px, ${drag.y}px) scale(1.03)`;
          }}
          aria-hidden="true"
          className={`pointer-events-none fixed top-0 left-0 z-50 overflow-hidden ${RADIUS} bg-panel shadow-[0_18px_48px_rgb(0_0_0/0.28)] ring-1 ring-accent/60 transition-opacity duration-100 ${paddingOf(
            draggedBlock.kind,
          )} ${merge ? 'opacity-80' : ''}`}
          style={{ width: drag.width, height: drag.height }}
        >
          {render(draggedBlock, false)}
        </div>
      )}
    </div>
  );
}

/** Neighbours jiggle in opposite directions. */
function jiggle(on: boolean, index: number): string {
  if (!on) return '';
  return index % 2 ? 'jiggle-a' : 'jiggle-b';
}

/** A size drawn as its shape: a square, a wide or tall bar, a large square, a full line. */
function SizeButton({
  w,
  h,
  unit = 1,
  active,
  onClick,
}: {
  w: number;
  h: number;
  /** The grid's columns for one of the coarse grid's (a fine grid's): the glyph draws coarse columns. */
  unit?: number;
  active: boolean;
  onClick: () => void;
}) {
  const label = `${w} × ${h}`;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`grid size-6 place-items-center rounded-md transition-colors duration-100 ${
        active ? 'bg-active text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
    >
      <SizeGlyph w={Math.max(1, Math.round(w / unit))} h={h} />
    </button>
  );
}
