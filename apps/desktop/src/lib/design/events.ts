import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import type { CaptureRequest } from './types';

/** What the backend emits as `ava://design` after a change: the canvas file, who made it and the nodes it touched. */
export type DesignChanged = { file: string; author: string | null; touched: string[] };

/** Subscribes to an event of the backend; a plain browser has no backend, so there it never fires. */
function subscribe<T>(event: string, listener: (payload: T) => void): () => void {
  if (!isTauri()) return () => {};
  let off: (() => void) | null = null;
  let closed = false;
  void listen<T>(event, (e) => listener(e.payload)).then((unlisten) => {
    if (closed) unlisten();
    else off = unlisten;
  });
  return () => {
    closed = true;
    off?.();
  };
}

/** Calls `listener` with every change the backend emits as `ava://design`. Returns the unsubscribe. */
export function onDesignState(listener: (state: DesignChanged) => void): () => void {
  return subscribe('ava://design', listener);
}

/** Calls `listener` with every screenshot the backend asks for (`ava://design-capture`). Returns the unsubscribe. */
export function onDesignCapture(listener: (request: CaptureRequest) => void): () => void {
  return subscribe('ava://design-capture', listener);
}
