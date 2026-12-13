import { CaretRightIcon, CheckIcon } from '@getnothing/icons';
import {
  createContext,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { browserRects } from '@/lib/browserCovers';
import type { IconComponent } from '@/lib/icons';
import { place, pointRect } from '@/lib/placement';
import { keyLabel } from '@/lib/platform';

import { Button } from './ui';

/** One line of a context menu, or `'separator'`. */
export type MenuItem =
  | 'separator'
  | {
      label: string;
      /** A second, quieter line, e.g. the current value. */
      hint?: string;
      icon?: IconComponent;
      /** A drawn mark instead of `icon`, e.g. an agent's logo. */
      mark?: ReactNode;
      /** A shortcut written on the right, as the Mac writes it: ⌘⌥C. */
      shortcut?: string;
      onSelect?: () => void;
      /** Opens a second menu beside this one instead. */
      submenu?: MenuItem[];
      danger?: boolean;
      disabled?: boolean;
      /** Shows a checkbox, ticked or not. */
      checked?: boolean;
    };

type ConfirmOptions = {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
};

/** A choice of a dialog, from the least to the most decisive; the last one is the default. */
export type Choice<T extends string> = { id: T; label: string; danger?: boolean };

type ChooseOptions<T extends string> = { title: string; body: string; choices: Choice<T>[] };

type Dialog = { title: string; body: string; choices: Choice<string>[]; resolve: (id: string | null) => void };

type Overlay = {
  /** Opens a menu at the pointer instead of the system's. Call it from `onContextMenu`. */
  openMenu: (event: ReactMouseEvent, items: MenuItem[]) => void;
  /** The same at a point of the window, for a menu a key opens. */
  openMenuAt: (x: number, y: number, items: MenuItem[]) => void;
  /**
   * For `onKeyDown`: the context-menu key, or Shift+F10, opens the focused item's menu by its top left corner, as a
   * right click would. Resolves to whether it did.
   */
  menuKey: (event: ReactKeyboardEvent, items: () => MenuItem[]) => boolean;
  /** Asks before something that cannot be undone; resolves to whether the user confirmed. */
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  /** Asks to pick one of a few choices, Cancel aside; resolves to the choice, or null for Cancel. */
  choose: <T extends string>(options: ChooseOptions<T>) => Promise<T | null>;
};

const OverlayContext = createContext<Overlay | null>(null);

export function useOverlay(): Overlay {
  const overlay = useContext(OverlayContext);
  if (!overlay) throw new Error('useOverlay needs an <OverlayProvider>');
  return overlay;
}

/**
 * The app's context menus and confirmation dialogs. The system menu never shows, except in text fields, where its
 * spelling and text services are worth keeping; elsewhere a right click on selected text offers Copy.
 */
export function OverlayProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const openMenu = useCallback((event: ReactMouseEvent, items: MenuItem[]) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, items });
  }, []);
  const openMenuAt = useCallback((x: number, y: number, items: MenuItem[]) => setMenu({ x, y, items }), []);
  const menuKey = useCallback((event: ReactKeyboardEvent, items: () => MenuItem[]) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return false;
    event.preventDefault();
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    setMenu({ x: box.left + Math.min(16, box.width / 2), y: box.top + Math.min(24, box.height), items: items() });
    return true;
  }, []);

  const choose = useCallback(
    <T extends string>(options: ChooseOptions<T>) =>
      new Promise<T | null>((resolve) => {
        setMenu(null);
        // On the next frame: the Enter that led here (renaming a file, say) would otherwise press its focused button.
        requestAnimationFrame(() =>
          setDialog({
            title: options.title,
            body: options.body,
            choices: options.choices,
            resolve: (id) => resolve(options.choices.find((c) => c.id === id)?.id ?? null),
          }),
        );
      }),
    [],
  );
  const confirm = useCallback(
    async ({ title, body, confirmLabel, danger }: ConfirmOptions) =>
      (await choose({ title, body, choices: [{ id: 'ok', label: confirmLabel, danger }] })) === 'ok',
    [choose],
  );

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      const selected = window.getSelection()?.toString() ?? '';
      setMenu(
        selected.trim()
          ? {
              x: event.clientX,
              y: event.clientY,
              items: [{ label: 'Copy', onSelect: () => void navigator.clipboard.writeText(selected) }],
            }
          : null,
      );
    };
    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  const value = useMemo(
    () => ({ openMenu, openMenuAt, menuKey, confirm, choose }),
    [openMenu, openMenuAt, menuKey, confirm, choose],
  );
  const close = (id: string | null) => {
    dialog?.resolve(id);
    setDialog(null);
  };

  return (
    <OverlayContext.Provider value={value}>
      {children}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {dialog && <ConfirmDialog {...dialog} onClose={close} />}
    </OverlayContext.Provider>
  );
}

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  // Kept inside the window: flipped to the left of the pointer when it would overflow, slid up from the bottom.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const { left, top } = place(pointRect(x, y), size, {
      side: 'right',
      align: 'start',
      offset: 0,
      viewport,
      avoid: browserRects(),
    });
    setPosition({ left, top });
  }, [x, y]);

  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      // The menu the focus is in: the main one or an open submenu.
      const menu =
        document.activeElement instanceof HTMLElement
          ? (document.activeElement.closest<HTMLElement>('[role="menu"]') ?? ref.current)
          : ref.current;
      const buttons = [...(menu?.querySelectorAll<HTMLElement>(':scope > [role^="menuitem"]:not(:disabled)') ?? [])];
      const at = buttons.findIndex((b) => b === document.activeElement);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const next = at < 0 && step > 0 ? 0 : at + step;
      buttons[(next + buttons.length) % buttons.length]?.focus();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    document.addEventListener('scroll', onClose, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', key);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
      document.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);

  return (
    <div ref={ref} style={position} className="fixed z-[70]" onContextMenu={(e) => e.preventDefault()}>
      <MenuList items={items} onClose={onClose} />
    </div>
  );
}

/** Menus float, so they are glass (denser than the sidebar, to read over anything), and lift in from where they open. */
const MENU_CLASS =
  'glass glass-strong relative flex min-w-52 origin-top-left animate-lift flex-col rounded-plate p-[5px] text-[13px]';

/** Menu rows, Orca-sized: one line each, an icon, the label, a shortcut or an arrow to a submenu. */
function MenuList({ items, onClose, className = '' }: { items: MenuItem[]; onClose: () => void; className?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);

  // A submenu opens after a short rest, so crossing rows on the way to it does not flicker.
  function hover(index: number | null) {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(index), index === null ? 250 : 120);
  }
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <div role="menu" className={`${MENU_CLASS} ${className}`}>
      {items.map((item, i) => {
        if (item === 'separator') {
          // oxlint-disable-next-line no-array-index-key -- separators have nothing else to tell them apart
          return <div key={`separator-${i}`} role="separator" className="mx-1.5 my-1 h-px bg-border" />;
        }
        const Icon = item.icon;
        const sub = item.submenu;
        return (
          <div key={item.label} className="relative" role="none" onPointerEnter={() => hover(sub ? i : null)}>
            <button
              type="button"
              role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={item.checked}
              aria-haspopup={sub ? 'menu' : undefined}
              aria-expanded={sub ? open === i : undefined}
              disabled={item.disabled}
              onClick={() => {
                if (sub) {
                  setOpen(i);
                  return;
                }
                onClose();
                item.onSelect?.();
              }}
              onKeyDown={(e) => {
                if (sub && e.key === 'ArrowRight') {
                  e.preventDefault();
                  setOpen(i);
                  requestAnimationFrame(() =>
                    e.currentTarget.parentElement
                      ?.querySelector<HTMLElement>('[role="menu"] [role^="menuitem"]:not(:disabled)')
                      ?.focus(),
                  );
                }
              }}
              className={`relative z-[2] flex h-[30px] w-full items-center gap-2.5 rounded-[7px] px-2 text-left transition-colors duration-[120ms] outline-none disabled:opacity-40 ${
                item.danger
                  ? 'text-danger hover:bg-danger/10 focus-visible:bg-danger/10'
                  : 'hover:bg-hover focus-visible:bg-hover'
              } ${open === i ? 'bg-hover' : ''}`}
            >
              {item.mark ??
                (Icon && <Icon className={`size-4 shrink-0 ${item.danger ? '' : 'text-muted'}`} variant="regular" />)}
              <span className="flex min-w-0 flex-1 items-baseline gap-2">
                <span className="truncate">{item.label}</span>
                {item.hint && <span className="truncate text-xs text-faint">{item.hint}</span>}
              </span>
              {item.shortcut && (
                <span className="ml-4 shrink-0 text-xs tracking-wider text-faint">{keyLabel(item.shortcut)}</span>
              )}
              {sub && <CaretRightIcon className="ml-2 size-3.5 shrink-0 text-faint" />}
              {item.checked !== undefined && (
                <span
                  className={`grid size-4 place-items-center rounded-[4px] border ${item.checked ? 'border-accent bg-accent text-on-accent' : 'border-border-strong'}`}
                >
                  {item.checked && <CheckIcon className="size-3" variant="bold" />}
                </span>
              )}
            </button>
            {sub && open === i && (
              <Submenu
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    e.stopPropagation();
                    setOpen(null);
                  }
                }}
              >
                <MenuList items={sub} onClose={onClose} />
              </Submenu>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * A submenu beside its row: to the right, or to the left when the window has no room there; its top lines up with the
 * row and slides up when it would pass the bottom. Placed relative to the row, which is positioned.
 */
function Submenu({ children, onKeyDown }: { children: ReactNode; onKeyDown: (e: ReactKeyboardEvent) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    const box = row.getBoundingClientRect();
    const anchor = { left: box.left, top: box.top - 5, width: box.width, height: box.height };
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const at = place(anchor, size, { side: 'right', align: 'start', offset: 4, viewport, avoid: browserRects() });
    setPosition({ left: at.left - box.left, top: at.top - box.top });
  }, []);
  return (
    <div
      ref={ref}
      className="absolute"
      style={position ?? { left: '100%', top: 0, visibility: 'hidden' }}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

function ConfirmDialog({
  title,
  body,
  choices,
  onClose,
}: {
  title: string;
  body: string;
  choices: Choice<string>[];
  onClose: (id: string | null) => void;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose(null);
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose(null)}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-body"
        className="glass relative flex w-full max-w-sm animate-sheet flex-col gap-2 rounded-sheet p-5 glass-strong"
      >
        <h2 id="confirm-title" className="text-[15px] font-semibold">
          {title}
        </h2>
        <p id="confirm-body" className="text-muted">
          {body}
        </p>
        <div className="mt-3 flex justify-end gap-2">
          <Button autoFocus onClick={() => onClose(null)}>
            Cancel
          </Button>
          {choices.map((choice, i) => {
            const last = i === choices.length - 1;
            let variant: 'destructive' | 'primary' | undefined;
            if (choice.danger) variant = 'destructive';
            else if (last) variant = 'primary';
            return (
              <Button key={choice.id} variant={variant} onClick={() => onClose(choice.id)}>
                {choice.label}
              </Button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
