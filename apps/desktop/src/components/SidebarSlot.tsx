import { type ReactNode, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

/**
 * The sidebar's places others fill: the views (Home lists its own there) and the sessions (the project on screen puts
 * them there). The sidebar registers each element (full or folded into a rail, so the elements change) and whether
 * it is folded, so what goes in can draw itself as a row or as an icon.
 */
type Place = 'views' | 'sessions';
const targets: Record<Place, HTMLElement | null> = { views: null, sessions: null };
let folded = false;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

function register(place: Place, element: HTMLElement | null) {
  if (element === targets[place]) return;
  targets[place] = element;
  notify();
}

/** The sidebar's ref for the element its sessions go in. */
export const sidebarSlotRef = (element: HTMLElement | null) => register('sessions', element);
/** The sidebar's ref for the element Home's views go in. */
export const sidebarViewsRef = (element: HTMLElement | null) => register('views', element);

/** Called by the sidebar: whether it is folded into its rail. */
export function setSidebarFolded(next: boolean) {
  if (next === folded) return;
  folded = next;
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The sidebar's marks, in pixels: `sm` in the full sidebar's lists, `md` in the rail, `lg` on a tile of its grids (the
 * `mark-sm`, `mark-md` and `mark-lg` tokens of `styles.css`), so a session's mark, a project's logo, a ring and the
 * avatar line up.
 */
export const MARK = { sm: 28, md: 28, lg: 32 } as const;

/**
 * The full sidebar's grids (the projects, the views, the sessions, Home's conversations): five tiles to a row, one
 * gap between them, filling its width; `GRID_TILE` is a tile's box.
 */
export const SIDEBAR_GRID = 'grid grid-cols-5 justify-items-center gap-tile-gap';
export const GRID_TILE = 'size-tile rounded-[12px]';

/** Whether the sidebar is folded into its 56 px rail: what goes in it is icons only. */
export function useSidebarFolded(): boolean {
  return useSyncExternalStore(subscribe, () => folded);
}

/** Renders its children in one of the sidebar's places (the sessions by default), when the sidebar shows. */
export function SidebarSlot({ place = 'sessions', children }: { place?: Place; children: ReactNode }) {
  const element = useSyncExternalStore(subscribe, () => targets[place]);
  return element ? createPortal(children, element) : null;
}
