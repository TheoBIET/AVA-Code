import { type ReactNode, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

/**
 * The sidebar's sessions place: the sidebar registers it (full or folded into a rail, so the element changes), the
 * project on screen renders its sessions into it.
 */
let target: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** The sidebar's ref for the element its sessions go in. */
export function sidebarSlotRef(element: HTMLElement | null) {
  if (element === target) return;
  target = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Renders its children in the sidebar's sessions place, when the sidebar shows. */
export function SidebarSlot({ children }: { children: ReactNode }) {
  const element = useSyncExternalStore(subscribe, () => target);
  return element ? createPortal(children, element) : null;
}
