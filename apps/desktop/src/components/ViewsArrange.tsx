import { CheckIcon, DotsSixVerticalIcon } from '@getnothing/icons';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { moveSlot, type ViewSlot } from '@/lib/viewLayout';

/** A view as the arranging shows it. */
export type ArrangeItem = ViewSlot & {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
};

/** What lets the user order and hide a list of views: the sidebar's, Home's. */
export type Arrange = {
  /** Every view in the user's order, listed or not. */
  items: ArrangeItem[];
  /** The one that cannot be hidden: where you land. */
  locked: string;
  /** Whether the user has arranged them: Reset has something to undo. */
  custom: boolean;
  onChange: (items: ArrangeItem[]) => void;
  onReset: () => void;
};

const DRAG = 'application/x-ava-view';

/**
 * Drag and drop for a list of views: a row picks up (it dims), and a line shows where it will land, above or below
 * the row under the pointer; in a grid (`axis` x), before or after the tile, along the row.
 */
export function useSlotDrag<S extends ViewSlot>(items: S[], onChange: (items: S[]) => void, axis: 'x' | 'y' = 'y') {
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const end = () => {
    setDragging(null);
    setDrop(null);
  };
  const props = (id: string) => ({
    draggable: true,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(DRAG, id);
      setDragging(id);
    },
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!dragging || dragging === id) return;
      e.preventDefault();
      e.stopPropagation();
      const box = e.currentTarget.getBoundingClientRect();
      const after = axis === 'x' ? e.clientX > box.left + box.width / 2 : e.clientY > box.top + box.height / 2;
      setDrop((d) => (d?.id === id && d.after === after ? d : { id, after }));
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (dragging && drop) onChange(moveSlot(items, dragging, drop.id, drop.after));
      end();
    },
    onDragEnd: end,
  });
  return { dragging, drop, props };
}

/** The line where a dragged view would land: across a row, or (`vertical`) beside a tile of a grid. */
export function DropLine({ at, vertical = false }: { at: 'before' | 'after'; vertical?: boolean }) {
  if (vertical)
    return (
      <span
        aria-hidden
        className={`pointer-events-none absolute inset-y-1.5 z-10 w-0.5 rounded-full bg-accent ${
          at === 'before' ? '-left-[3px]' : '-right-[3px]'
        }`}
      />
    );
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-accent ${
        at === 'before' ? '-top-px' : '-bottom-px'
      }`}
    />
  );
}

/**
 * Customize views: every view with a checkbox (listed or not) and a handle to drag it to its place, and Reset. It
 * opens beside the sidebar and closes on a click outside or Escape.
 */
export function ViewsPopover({ arrange, anchor, onClose }: { arrange: Arrange; anchor: DOMRect; onClose: () => void }) {
  const { items, locked, custom, onChange, onReset } = arrange;
  const box = useRef<HTMLDivElement>(null);
  const { dragging, drop, props } = useSlotDrag(items, onChange);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (box.current && e.target instanceof Node && !box.current.contains(e.target)) onClose();
    };
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [onClose]);
  // Beside the list, kept inside the window.
  const [top, setTop] = useState(anchor.top);
  useEffect(() => {
    const height = box.current?.offsetHeight ?? 0;
    setTop(Math.max(8, Math.min(anchor.top, window.innerHeight - height - 8)));
  }, [anchor.top, items.length]);
  const toggle = (id: string) => onChange(items.map((s) => (s.id === id ? { ...s, shown: !s.shown } : s)));
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label="Customize views"
      style={{ left: anchor.right + 8, top }}
      className="glass fixed z-50 w-60 animate-lift rounded-control p-1.5 glass-strong"
    >
      <p className="px-2 pt-1 pb-1.5 text-[11px] font-medium text-faint">Customize views</p>
      <ul className="flex flex-col gap-px">
        {items.map((item) => {
          const Icon = item.icon;
          const fixed = item.id === locked;
          return (
            <li
              key={item.id}
              {...props(item.id)}
              className={`group/row relative flex h-[30px] items-center gap-2 rounded-chip pr-2 pl-1 hover:bg-hover ${
                dragging === item.id ? 'opacity-40' : ''
              }`}
            >
              {drop?.id === item.id && <DropLine at={drop.after ? 'after' : 'before'} />}
              <DotsSixVerticalIcon
                aria-hidden
                className="size-3.5 shrink-0 cursor-grab text-faint opacity-60 group-hover/row:opacity-100"
              />
              <button
                type="button"
                role="checkbox"
                aria-checked={item.shown}
                aria-label={`${item.shown ? 'Hide' : 'Show'} ${item.label}`}
                disabled={fixed}
                onClick={() => toggle(item.id)}
                className={`grid size-4 shrink-0 place-items-center rounded-[5px] border transition-colors disabled:opacity-50 ${
                  item.shown ? 'border-accent bg-accent text-on-accent' : 'border-border-strong text-transparent'
                }`}
              >
                <CheckIcon className="size-3" variant="bold" />
              </button>
              <Icon className={`size-4 shrink-0 ${item.shown ? 'text-muted' : 'text-faint'}`} />
              <span className={`flex-1 truncate ${item.shown ? 'text-foreground' : 'text-faint'}`}>{item.label}</span>
            </li>
          );
        })}
      </ul>
      <div className="mt-1 flex items-center justify-between border-t border-border px-1 pt-1.5">
        <span className="px-1 text-[11px] text-faint">Drag to reorder</span>
        <button
          type="button"
          disabled={!custom}
          onClick={onReset}
          className="press rounded-chip px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          Reset to default
        </button>
      </div>
    </div>,
    document.body,
  );
}
