import { CheckIcon, DotsSixVerticalIcon, PlusIcon } from '@getnothing/icons';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { moveSlot, type ViewSlot } from '@/lib/viewLayout';

import { Button } from './ui';

/** A view as the arranging shows it. */
export type ArrangeItem = ViewSlot & {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  /** An add-on: removed rather than hidden. */
  addon?: boolean;
};

/** An add-on as the gallery offers it. */
export type AddonCard = {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  /** What it is for, in a line. */
  description: string;
  added: boolean;
  /** A word on why it may be wanted: Linked, when the project has one. */
  hint?: string;
};

/** The add-ons a list of views can add, and adding or removing one. */
export type Addons = {
  /** Every add-on, added or not. */
  catalog: AddonCard[];
  onAdd: (id: string) => void;
  /** Hides its view; its data stays. */
  onRemove: (id: string) => void;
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
  /** Its add-ons, when it has some: the + opens their gallery. */
  addons?: Addons;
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
  useDismiss(box, onClose);
  // Beside the list, kept inside the window.
  const [top, setTop] = useState(anchor.top);
  useEffect(() => {
    const height = box.current?.offsetHeight ?? 0;
    setTop(Math.max(8, Math.min(anchor.top, window.innerHeight - height - 8)));
  }, [anchor.top, items.length]);
  const toggle = (item: ArrangeItem) => {
    if (item.addon) arrange.addons?.onRemove(item.id);
    else onChange(items.map((s) => (s.id === item.id ? { ...s, shown: !s.shown } : s)));
  };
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
                aria-label={item.addon ? `Remove ${item.label}` : `${item.shown ? 'Hide' : 'Show'} ${item.label}`}
                title={item.addon ? 'An add-on: unchecked, it goes back to the gallery, its data kept' : undefined}
                disabled={fixed}
                onClick={() => toggle(item)}
                className={`grid size-4 shrink-0 place-items-center rounded-[5px] border transition-colors disabled:opacity-50 ${
                  item.shown ? 'border-accent bg-accent text-on-accent' : 'border-border-strong text-transparent'
                }`}
              >
                <CheckIcon className="size-3" variant="bold" />
              </button>
              <Icon className={`size-4 shrink-0 ${item.shown ? 'text-muted' : 'text-faint'}`} />
              <span className={`flex-1 truncate ${item.shown ? 'text-foreground' : 'text-faint'}`}>{item.label}</span>
              {item.addon && <span className="text-[11px] text-faint">Add-on</span>}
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

/** Closes a popover on a click outside it or Escape. */
function useDismiss(box: React.RefObject<HTMLElement | null>, onClose: () => void) {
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
  }, [box, onClose]);
}

/**
 * The add-ons' gallery, opened by the views' +: every add-on with what it is for, Add on those not added and Remove on
 * the others. Adding one lists its view (and opens it); removing one hides it, its data kept. Its foot leads to
 * Customize views… (`onCustomize`). Beside the sidebar, closed by a click outside or Escape.
 */
export function AddonsGallery({
  addons,
  anchor,
  onClose,
  onCustomize,
}: {
  addons: Addons;
  anchor: DOMRect;
  onClose: () => void;
  onCustomize: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, onClose);
  const [top, setTop] = useState(anchor.top);
  useEffect(() => {
    const height = box.current?.offsetHeight ?? 0;
    setTop(Math.max(8, Math.min(anchor.top, window.innerHeight - height - 8)));
  }, [anchor.top, addons.catalog.length]);
  const waiting = addons.catalog.filter((a) => !a.added);
  const added = addons.catalog.filter((a) => a.added);
  const row = (addon: AddonCard) => {
    const Icon = addon.icon;
    return (
      <li key={addon.id} className="flex items-center gap-2.5 rounded-chip px-1.5 py-1.5 hover:bg-hover">
        <span className="grid size-8 shrink-0 place-items-center bg-well squircle text-muted shadow-[inset_0_0_0_1px_var(--color-border)]">
          <Icon className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5">
            <b className="truncate font-medium">{addon.label}</b>
            {addon.hint && (
              <span className="shrink-0 rounded-full bg-active px-1.5 text-[10.5px] text-muted">{addon.hint}</span>
            )}
          </span>
          <small className="line-clamp-2 text-[11.5px] leading-snug text-faint">{addon.description}</small>
        </span>
        {addon.added ? (
          <Button
            variant="ghost"
            aria-label={`Remove ${addon.label}`}
            title="Hides its view; its data stays"
            onClick={() => addons.onRemove(addon.id)}
          >
            Remove
          </Button>
        ) : (
          <Button aria-label={`Add ${addon.label}`} onClick={() => addons.onAdd(addon.id)}>
            <PlusIcon /> Add
          </Button>
        )}
      </li>
    );
  };
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label="Add-ons"
      style={{ left: anchor.right + 8, top }}
      className="glass fixed z-50 flex max-h-[calc(100vh-16px)] w-80 animate-lift flex-col rounded-control p-1.5 glass-strong"
    >
      <div className="px-2 pt-1 pb-2">
        <p className="font-medium">Add-ons</p>
        <p className="text-[11.5px] text-faint">Views to add beside the core ones. Removing one keeps its data.</p>
      </div>
      <div className="min-h-0 overflow-y-auto">
        {waiting.length > 0 ? (
          <ul aria-label="Add-ons to add" className="flex flex-col gap-px">
            {waiting.map(row)}
          </ul>
        ) : (
          <p className="px-2 pb-2 text-[12px] text-faint">Every add-on is in.</p>
        )}
        {added.length > 0 && (
          <>
            <p className="mt-1 border-t border-border px-2 pt-2 pb-1 text-[11px] font-medium text-faint">Added</p>
            <ul aria-label="Add-ons added" className="flex flex-col gap-px">
              {added.map(row)}
            </ul>
          </>
        )}
      </div>
      <div className="mt-1 flex items-center justify-end border-t border-border px-1 pt-1.5">
        <button
          type="button"
          onClick={onCustomize}
          className="press rounded-chip px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-foreground"
        >
          Customize views…
        </button>
      </div>
    </div>,
    document.body,
  );
}
