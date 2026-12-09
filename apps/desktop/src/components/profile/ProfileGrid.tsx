import { EyeOff, Minus, SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Profile, ProfileBlock } from '@/lib/api';
import { BLOCKS, sizesOf } from '@/lib/profile';

import { IconButton } from '../ui';
import { SizeGlyph } from './ProfileKit';

/** The grid's rhythm: a row unit, the gap, and what a block of height 1 is (two units and the gap between). */
const UNIT = 68;
const GAP = 12;
const STEP = 2 * UNIT + 2 * GAP;
const LONG_PRESS = 520;

const CARD: Record<Profile['cards'], string> = {
  outline: 'border border-border bg-panel',
  filled: 'border border-transparent bg-hover/70',
  plain: 'border border-transparent',
};

type Props = {
  profile: Profile;
  blocks: ProfileBlock[];
  editing: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onReorder: (blocks: ProfileBlock[]) => void;
  onUpdate: (id: string, patch: Partial<ProfileBlock>) => void;
  onRemove: (block: ProfileBlock) => void;
  onSettings: (block: ProfileBlock) => void;
  /** A long press on a block, outside edit mode. */
  onLongPress: () => void;
  render: (block: ProfileBlock, selected: boolean) => ReactNode;
};

/** How many columns fit: the chosen number, fewer when the page is narrow. */
function useColumns(wanted: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(wanted);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      setColumns(Math.max(1, Math.min(wanted, Math.floor((width + GAP) / 172))));
      setHeight(entry?.contentRect.height ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [wanted]);
  return { ref, columns, height };
}

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

type Drag = { id: string; width: number; height: number; x: number; y: number };

/**
 * The page's grid. In view mode it is plain CSS grid. In edit mode, as on an iPhone's home screen, the cells show,
 * blocks jiggle a little, a block is picked up by pressing on it and the others make way (the order is what is saved;
 * the grid packs the blocks), and the corner of the selected one resizes it to the sizes its widget supports.
 */
export function ProfileGrid(props: Props) {
  const { profile, blocks, editing, selected, onSelect, onReorder, onUpdate, onRemove, onSettings, render } = props;
  const { ref, columns, height } = useColumns(profile.columns);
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
  const live = useRef({ blocks, columns, onReorder, onUpdate, onSelect, onLongPress: props.onLongPress });
  live.current = { blocks, columns, onReorder, onUpdate, onSelect, onLongPress: props.onLongPress };

  const list = (order ?? blocks).filter((b) => editing || !b.hidden);

  // Blocks that move because another was dropped, resized or removed glide to their new place.
  useLayoutEffect(() => {
    const next = new Map<string, { x: number; y: number }>();
    for (const [id, el] of els.current) {
      const at = { x: el.offsetLeft, y: el.offsetTop };
      next.set(id, at);
      const before = positions.current.get(id);
      if (!before || !editing || id === drag?.id || reducedMotion()) continue;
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

    /** Moves the dragged block to where the pointer is: over another block, or past the last one. */
    const hover = () => {
      const current = orderRef.current;
      if (!current) return;
      const box = grid.getBoundingClientRect();
      const px = last.x - box.left;
      const py = last.y - box.top;
      const over = current.find((b) => {
        if (b.id === block.id) return false;
        const t = els.current.get(b.id);
        return (
          !!t &&
          px >= t.offsetLeft &&
          px < t.offsetLeft + t.offsetWidth &&
          py >= t.offsetTop &&
          py < t.offsetTop + t.offsetHeight
        );
      });
      let to = -1;
      if (over) to = current.findIndex((b) => b.id === over.id);
      else {
        const lastEl = els.current.get(current.filter((b) => b.id !== block.id).at(-1)?.id ?? '');
        if (lastEl && py > lastEl.offsetTop + lastEl.offsetHeight) to = current.length - 1;
      }
      const from = current.findIndex((b) => b.id === block.id);
      if (to < 0 || from === to) return;
      const next = [...current];
      const [moved] = next.splice(from, 1);
      if (moved) next.splice(to, 0, moved);
      setOrderBoth(next);
      anchor = { x: last.x, y: last.y };
    };
    // After a swap the pointer must travel a little before the next one, or two sizes would flicker.
    let anchor = { x: -999, y: -999 };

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
        if (Math.hypot(ev.clientX - anchor.x, ev.clientY - anchor.y) > 8) hover();
      },
      end: (ev, moved) => {
        cancelAnimationFrame(raf);
        const final = orderRef.current;
        if (moved && ev && final && final.some((b, i) => b.id !== live.current.blocks[i]?.id))
          live.current.onReorder(final);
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
    const allowed = sizesOf(block.kind, cols);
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
        if (now && (now.w !== best.w || now.h !== best.h)) live.current.onUpdate(block.id, { w: best.w, h: best.h });
      },
      end: () => setResizing(null),
    });
  }

  const rows = Math.max(1, Math.ceil((height + GAP) / STEP));

  return (
    <div
      ref={ref}
      className={`relative grid min-w-0 grid-flow-row-dense ${profile.layout === 'split' ? 'mt-6' : ''}`}
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gridAutoRows: `${UNIT}px`,
        gap: GAP,
      }}
    >
      {editing && (
        // The cells of the grid: where a block can land.
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 grid animate-fade overflow-hidden"
          style={{
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gridAutoRows: `${STEP - GAP}px`,
            gap: GAP,
          }}
        >
          {Array.from({ length: columns * rows }, (_, i) => (
            // Each cell draws its right and bottom edge in the middle of the gap: a dotted lattice behind the blocks.
            <span key={i} className="relative">
              <span className="absolute top-0 -right-1.5 bottom-[-6px] left-0 border-r border-b border-dotted border-border-strong" />
            </span>
          ))}
        </div>
      )}
      {list.map((block, index) => {
        const sizes = sizesOf(block.kind, columns);
        const w = Math.min(block.w, columns);
        const rowSpan = block.kind === 'heading' ? 1 : block.h * 2;
        const isSelected = editing && selected === block.id;
        const isDragged = drag?.id === block.id;
        const spec = BLOCKS[block.kind];
        const bare = block.kind === 'heading' || block.kind === 'image';
        let ring = '';
        if (isSelected) ring = 'ring-2 ring-accent';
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
            style={{
              gridColumn: `span ${w}`,
              gridRow: `span ${rowSpan}`,
              animationDelay: editing ? `${-((index * 83) % 260)}ms` : undefined,
            }}
            className={`group/block relative min-w-0 rounded-xl transition-[box-shadow,opacity,background-color,border-color] duration-150 ${
              editing ? '' : 'animate-enter'
            } ${block.kind === 'heading' ? '' : CARD[profile.cards]} ${jiggle(
              editing && !isSelected && !isDragged,
              index,
            )} ${editing ? 'cursor-grab touch-none' : ''} ${ring} ${
              isDragged ? 'z-0 border-dashed !border-accent/50 !bg-accent/5 ring-0' : ''
            } ${block.hidden && !isDragged ? 'opacity-45' : ''}`}
          >
            <div
              className={`h-full overflow-hidden rounded-xl ${bare ? '' : 'p-4'} ${block.kind === 'heading' ? 'px-1' : ''} ${
                editing ? 'pointer-events-none select-none' : ''
              } ${isDragged ? 'invisible' : ''}`}
            >
              {render(block, isSelected)}
            </div>
            {editing && !isDragged && (
              <>
                <button
                  type="button"
                  data-no-drag
                  aria-label={`Remove ${block.title ?? spec.label}`}
                  title="Remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(block);
                  }}
                  className="absolute -top-2 -left-2 z-10 grid size-[22px] animate-pop place-items-center rounded-full border border-border-strong bg-foreground text-panel transition-transform duration-100 hover:scale-110 active:scale-95"
                >
                  <Minus className="size-3" strokeWidth={3} />
                </button>
                {block.hidden && (
                  <span className="absolute bottom-1.5 left-1.5 rounded bg-panel px-1.5 py-0.5 text-[11px] text-muted">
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
                            active={w === s.w && block.h === s.h}
                            onClick={() => onUpdate(block.id, { w: s.w, h: s.h })}
                          />
                        ))}
                      {block.kind !== 'heading' && <span className="mx-0.5 h-4 w-px bg-border" />}
                      <IconButton
                        size="sm"
                        label={block.hidden ? 'Show' : 'Hide'}
                        onClick={() => onUpdate(block.id, { hidden: !block.hidden })}
                      >
                        <EyeOff className="size-3.5" />
                      </IconButton>
                      <IconButton size="sm" label="Settings" onClick={() => onSettings(block)}>
                        <SlidersHorizontal className="size-3.5" />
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
                        className="absolute -right-1.5 -bottom-1.5 z-10 grid size-5 cursor-nwse-resize touch-none place-items-center rounded-full border-2 border-accent bg-panel"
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
      {drag && (
        <div
          ref={(g) => {
            ghost.current = g;
            if (g) g.style.transform = `translate(${drag.x}px, ${drag.y}px) scale(1.03)`;
          }}
          aria-hidden="true"
          className={`pointer-events-none fixed top-0 left-0 z-50 overflow-hidden rounded-xl bg-panel shadow-[0_18px_48px_rgb(0_0_0/0.28)] ring-1 ring-accent/60 ${
            BLOCKS_BARE.has(blocks.find((b) => b.id === drag.id)?.kind ?? 'note') ? '' : 'p-4'
          }`}
          style={{ width: drag.width, height: drag.height }}
        >
          {(() => {
            const dragged = blocks.find((b) => b.id === drag.id);
            return dragged ? render(dragged, false) : null;
          })()}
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

const BLOCKS_BARE = new Set(['heading', 'image']);

/** A size drawn as its shape: a square, a wide or tall bar, a large square, a full line. */
function SizeButton({ w, h, active, onClick }: { w: number; h: number; active: boolean; onClick: () => void }) {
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
      <SizeGlyph w={w} h={h} />
    </button>
  );
}
