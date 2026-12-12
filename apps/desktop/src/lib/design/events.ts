import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import { subscribeBrowserCapture, subscribeBrowserDesign } from './browserDesign';
import type { CaptureRequest, DesignState } from './types';

/**
 * Calls `listener` with every state the backend emits as `ava://design` (the whole document after each change); in a
 * plain browser, with the ones the in-memory stand-in emits. Returns the unsubscribe.
 */
export function onDesignState(listener: (state: DesignState) => void): () => void {
  if (!isTauri()) return subscribeBrowserDesign(listener);
  let off: (() => void) | null = null;
  let closed = false;
  void listen<DesignState>('ava://design', (event) => listener(event.payload)).then((unlisten) => {
    if (closed) unlisten();
    else off = unlisten;
  });
  return () => {
    closed = true;
    off?.();
  };
}

/**
 * Calls `listener` with every screenshot the backend asks for (`ava://design-capture`); in a plain browser, with the
 * ones the dev helper asks for. Returns the unsubscribe.
 */
export function onDesignCapture(listener: (request: CaptureRequest) => void): () => void {
  if (!isTauri()) return subscribeBrowserCapture(listener);
  let off: (() => void) | null = null;
  let closed = false;
  void listen<CaptureRequest>('ava://design-capture', (event) => listener(event.payload)).then((unlisten) => {
    if (closed) unlisten();
    else off = unlisten;
  });
  return () => {
    closed = true;
    off?.();
  };
}
