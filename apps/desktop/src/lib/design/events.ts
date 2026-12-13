import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import { browserDesignEvents } from './browserCanvas';
import type { CanvasState, CaptureRequest, ServerRun, ServerStatus } from './types';

/** What the activity marks read of a canvas change: the file, who made it and what it touched. */
export type DesignChanged = Pick<CanvasState, 'file' | 'author' | 'touched'>;

/** Subscribes to an event of the backend; in a plain browser (`pnpm dev:web`), to the fake design backend's. */
function subscribe<T>(event: string, browser: (listener: (payload: T) => void) => () => void) {
  return (listener: (payload: T) => void): (() => void) => {
    if (!isTauri()) return browser(listener);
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
  };
}

/** Every new state of an open canvas (`ava://design-canvas`), whoever changed it. Returns the unsubscribe. */
export const onCanvasState = subscribe<CanvasState>('ava://design-canvas', browserDesignEvents.canvas.on);

/** Every screenshot an agent asks for (`ava://design-capture`). Returns the unsubscribe. */
export const onCaptureRequest = subscribe<CaptureRequest>('ava://design-capture', browserDesignEvents.capture.on);

/** Every change of a design server (`ava://design-server`), of any folder. Returns the unsubscribe. */
export const onServerStatus = subscribe<ServerStatus>('ava://design-server', browserDesignEvents.server.on);

/** A design server to run in a terminal tab (`design-server-run`). Returns the unsubscribe. */
export const onServerRun = subscribe<ServerRun>('design-server-run', browserDesignEvents.run.on);
