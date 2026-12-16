// The selected element that can be resized on the canvas: the panel that writes its changes says so (`StylePanel`),
// the canvas draws its handles and hands it the size dragged to.
import { useSyncExternalStore } from 'react';

export type ResizeTarget = {
  frameId: string;
  path: string;
  /** Shows a size without writing it; null takes it back. */
  preview: (style: Record<string, string> | null) => void;
  /** Writes the size dragged to, on the axes that changed. */
  resize: (size: { width?: number; height?: number }) => void;
};

let target: ResizeTarget | null = null;
const listeners = new Set<() => void>();

/** Sets the element that can be resized, or none; the one to forget only if it is still the one set. */
export function setResizeTarget(next: ResizeTarget | null, forget?: ResizeTarget) {
  if (next === null && forget && target !== forget) return;
  target = next;
  for (const listener of listeners) listener();
}

export const resizeTarget = (): ResizeTarget | null => target;

export function useResizeTarget(): ResizeTarget | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => target,
  );
}

/** The size dragged to from `start`, by `delta` screen pixels at `zoom`: whole pixels, at least 1. */
export function draggedSize(start: number, delta: number, zoom: number): number {
  return Math.max(1, Math.round(start + delta / zoom));
}
