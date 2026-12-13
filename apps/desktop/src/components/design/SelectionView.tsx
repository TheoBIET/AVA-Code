import {
  AlignBottomIcon,
  AlignCenterHorizontalIcon,
  AlignCenterVerticalIcon,
  AlignLeftIcon,
  AlignRightIcon,
  AlignTopIcon,
  ColumnsIcon,
  RowsIcon,
} from '@getnothing/icons';

import { type AlignEdge, type Camera, type Rect, rectToScreen } from '@/lib/design/geometry';
import type { IconComponent } from '@/lib/icons';

import { useTooltip } from '../Floating';

/** The handles, as fractions of the box, with the cursor each shows. */
const HANDLES: { x: 0 | 0.5 | 1; y: 0 | 0.5 | 1; cursor: string }[] = [
  { x: 0, y: 0, cursor: 'nwse-resize' },
  { x: 0.5, y: 0, cursor: 'ns-resize' },
  { x: 1, y: 0, cursor: 'nesw-resize' },
  { x: 1, y: 0.5, cursor: 'ew-resize' },
  { x: 1, y: 1, cursor: 'nwse-resize' },
  { x: 0.5, y: 1, cursor: 'ns-resize' },
  { x: 0, y: 1, cursor: 'nesw-resize' },
  { x: 0, y: 0.5, cursor: 'ew-resize' },
];

/** Under this on screen, a side's middle handle is left out (the corners still resize). */
const SIDE_HANDLE_MIN = 40;

/** An item's box, with its id. */
export type Placed = { id: string; rect: Rect };

const outline = (r: Rect) => ({ left: r.x, top: r.y, width: r.width, height: r.height });

/**
 * The selection on the canvas's screen-space layer: a 1 px outline around each selected item, a fainter one around
 * the twins that move with them, the hovered item's outline, and the selection's box with its eight handles and its
 * size below it.
 */
export function SelectionView({
  camera,
  selected,
  twins,
  hover,
  bounds,
  handles,
}: {
  camera: Camera;
  /** The selected items' world boxes, by id. */
  selected: Placed[];
  /** The world boxes of the twins that go along. */
  twins: Placed[];
  hover: Rect | null;
  bounds: Rect | null;
  /** The box shows its handles and size (not while it is being moved). */
  handles: boolean;
}) {
  const box = bounds ? rectToScreen(bounds, camera) : null;
  return (
    <>
      {hover && (
        <div
          className="absolute shadow-[0_0_0_1.5px_var(--color-accent)]"
          style={outline(rectToScreen(hover, camera))}
        />
      )}
      {twins.map(({ id, rect: t }) => (
        <div
          key={id}
          className="absolute border border-dashed border-accent/70"
          style={outline(rectToScreen(t, camera))}
        />
      ))}
      {selected.length > 1 &&
        selected.map(({ id, rect: s }) => (
          <div
            key={id}
            className="absolute shadow-[0_0_0_1px_var(--color-accent)]"
            style={outline(rectToScreen(s, camera))}
          />
        ))}
      {box && (
        <div className="absolute shadow-[0_0_0_1px_var(--color-accent)]" style={outline(box)}>
          {handles &&
            HANDLES.filter(
              (h) => (h.x !== 0.5 || box.width >= SIDE_HANDLE_MIN) && (h.y !== 0.5 || box.height >= SIDE_HANDLE_MIN),
            ).map((h) => (
              <div
                key={`${h.x},${h.y}`}
                data-handle={`${h.x},${h.y}`}
                className="pointer-events-auto absolute grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center"
                style={{ left: `${h.x * 100}%`, top: `${h.y * 100}%`, cursor: h.cursor }}
              >
                <span className="size-2 rounded-[2px] bg-on-accent shadow-[0_0_0_1px_var(--color-accent),0_1px_2px_rgb(0_0_0/0.25)]" />
              </div>
            ))}
          {handles && bounds && (
            <span className="num absolute top-full left-1/2 mt-2 -translate-x-1/2 rounded-[4px] bg-accent px-1.5 text-[11px] leading-[18px] font-medium whitespace-nowrap text-on-accent">
              {Math.round(bounds.width)} × {Math.round(bounds.height)}
            </span>
          )}
        </div>
      )}
    </>
  );
}

const ALIGN: { edge: AlignEdge; label: string; icon: IconComponent }[] = [
  { edge: 'left', label: 'Align left', icon: AlignLeftIcon },
  { edge: 'hcenter', label: 'Align horizontal centres', icon: AlignCenterHorizontalIcon },
  { edge: 'right', label: 'Align right', icon: AlignRightIcon },
  { edge: 'top', label: 'Align top', icon: AlignTopIcon },
  { edge: 'vcenter', label: 'Align vertical centres', icon: AlignCenterVerticalIcon },
  { edge: 'bottom', label: 'Align bottom', icon: AlignBottomIcon },
];

const BUTTON =
  'grid size-7 place-items-center rounded-control text-muted transition-colors duration-100 outline-none hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';

/** The strip's height and its space from the selection's title rows. */
const STRIP_H = 36;
const STRIP_GAP = 30;

/**
 * Align and distribute for two items or more, in a glass strip above the selection (below it when the top of the
 * canvas is too near); the right panel takes them over later. Distributing needs three.
 */
export function AlignStrip({
  bounds,
  camera,
  canDistribute,
  onAlign,
  onDistribute,
}: {
  bounds: Rect;
  camera: Camera;
  canDistribute: boolean;
  onAlign: (edge: AlignEdge) => void;
  onDistribute: (axis: 'x' | 'y') => void;
}) {
  const { tipProps, node } = useTooltip({ side: 'top', delay: 350 });
  const r = rectToScreen(bounds, camera);
  const above = r.y - STRIP_GAP - STRIP_H;
  const top = above >= 56 ? above : r.y + r.height + 40;
  const button = (label: string, Icon: IconComponent, run: () => void, disabled = false) => (
    <button
      key={label}
      type="button"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={`${BUTTON} ${disabled ? 'opacity-40 hover:bg-transparent hover:text-muted' : ''}`}
      onClick={() => !disabled && run()}
      {...tipProps(label)}
    >
      <Icon className="size-4" />
    </button>
  );
  return (
    <div
      role="toolbar"
      aria-label="Align"
      data-canvas-ui
      className="glass pointer-events-auto absolute z-10 flex -translate-x-1/2 animate-fade items-center gap-0.5 rounded-glass p-1 glass-strong"
      style={{ left: r.x + r.width / 2, top }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {ALIGN.slice(0, 3).map((a) => button(a.label, a.icon, () => onAlign(a.edge)))}
      <div aria-hidden className="mx-0.5 h-4 w-px bg-border" />
      {ALIGN.slice(3).map((a) => button(a.label, a.icon, () => onAlign(a.edge)))}
      <div aria-hidden className="mx-0.5 h-4 w-px bg-border" />
      {button(
        canDistribute ? 'Distribute horizontally' : 'Distribute horizontally: select 3 or more',
        ColumnsIcon,
        () => onDistribute('x'),
        !canDistribute,
      )}
      {button(
        canDistribute ? 'Distribute vertically' : 'Distribute vertically: select 3 or more',
        RowsIcon,
        () => onDistribute('y'),
        !canDistribute,
      )}
      {node}
    </div>
  );
}
