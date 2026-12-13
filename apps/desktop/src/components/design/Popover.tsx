import { CheckIcon } from '@getnothing/icons';
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import type { IconComponent } from '@/lib/icons';
import { menuStep } from '@/lib/menuNav';
import type { Rect, Side } from '@/lib/placement';

import { useFloating } from '../Floating';

const ROWS = '[role^="menuitem"]:not(:disabled)';

/**
 * A menu of the canvas's toolbar: glass, above its button (it sits at the bottom of the canvas; `side` 'bottom' for a
 * bar at the top), kept in the window,
 * portalled out of the toolbar's glass. A press outside it (but on its button, which toggles it) or Escape closes it.
 * Keyboard as the app's context menus: it opens on its checked row (or the first), the arrows move and wrap, Home and
 * End jump to the ends, Enter and Space choose, and Escape gives the focus back to its button, as closing a dialog
 * does. The row with the focus is lit while the keyboard leads (the menu opened from a focused button, or a key moved
 * in it), whatever the browser thinks of a focus set from code; the pointer moving takes the lead back, and then only
 * the row under it is lit.
 */
export function Popover({
  anchor,
  button,
  label,
  onClose,
  children,
  className = 'min-w-52',
  side = 'top',
  role = 'menu',
}: {
  anchor: Rect;
  /** The button that opens it: a press there is the button's own. */
  button: HTMLElement | null;
  label: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  side?: Side;
  /** A dialog (a field to write in) keeps its own keys and focus: no menu rows to move through. */
  role?: 'menu' | 'dialog';
}) {
  const { ref, style, placement } = useFloating<HTMLDivElement>(anchor, { side, align: 'center', offset: 8 });
  const isMenu = role === 'menu';
  const [keys, setKeys] = useState(() => {
    try {
      return button?.matches(':focus-visible') ?? false;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return;
      if (ref.current?.contains(e.target) || button?.contains(e.target)) return;
      onClose();
    };
    // Before the window's shortcuts: Escape closes the menu and does nothing else.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
      button?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [onClose, button, ref]);

  // Once placed (it is hidden until then, and a hidden row takes no focus).
  const placed = placement !== null;
  useLayoutEffect(() => {
    if (!placed) return;
    const menu = ref.current;
    if (!menu) return;
    if (isMenu) {
      const first =
        menu.querySelector<HTMLElement>(`${ROWS}[aria-checked="true"]`) ?? menu.querySelector<HTMLElement>(ROWS);
      first?.focus({ preventScroll: true });
    }
    return () => {
      // A row chosen, a dialog closed: the focus would fall to the page; it goes back to the button that opened it.
      const at = document.activeElement;
      if (!at || at === document.body || menu.contains(at)) button?.focus({ preventScroll: true });
    };
  }, [placed, ref, button, isMenu]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isMenu) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(ROWS)];
    const at = rows.findIndex((row) => row === document.activeElement);
    const next = menuStep(at, rows.length, e.key);
    if (next === null) return;
    e.preventDefault();
    setKeys(true);
    rows[next]?.focus({ preventScroll: true });
  };

  return createPortal(
    <div
      ref={ref}
      role={role}
      aria-label={label}
      data-keys={keys || undefined}
      onKeyDown={onKeyDown}
      onPointerMove={() => keys && setKeys(false)}
      style={style}
      className={`glass fixed z-[70] flex animate-lift flex-col rounded-plate p-[5px] text-[13px] glass-strong ${
        side === 'bottom' ? 'origin-top' : 'origin-bottom'
      } ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
}

/** A row of a toolbar menu, Orca-sized like the app's context menus: a mark, the label, a hint, a key or a tick. */
export function MenuRow({
  label,
  hint,
  icon: Icon,
  mark,
  shortcut,
  checked,
  onSelect,
}: {
  label: string;
  hint?: string;
  icon?: IconComponent;
  mark?: ReactNode;
  shortcut?: string;
  /** Shows a tick when true; undefined leaves no room for one. */
  checked?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      onClick={onSelect}
      className="flex h-[30px] w-full items-center gap-2.5 rounded-[7px] px-2 text-left transition-colors duration-[120ms] outline-none hover:bg-hover [[data-keys]_&]:focus:bg-hover"
    >
      {mark ?? (Icon && <Icon className="size-4 shrink-0 text-muted" variant="regular" />)}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="truncate">{label}</span>
        {hint && <span className="truncate text-xs text-faint">{hint}</span>}
      </span>
      {shortcut && <span className="ml-4 shrink-0 text-xs tracking-wider text-faint">{shortcut}</span>}
      {checked !== undefined && (
        <CheckIcon className={`size-3.5 shrink-0 text-accent-text ${checked ? '' : 'invisible'}`} variant="bold" />
      )}
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="mx-1.5 my-1 h-px bg-border" />;
}
