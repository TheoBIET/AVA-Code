// The captures an agent asks for (`ava://design-capture`, answered through `designCaptureDone`): taken in the frame
// live on the canvas when there is one, else in the frame's page loaded offscreen for the time of the capture.
import { type Bridge, captureFrame, PageLeft } from './captures';
import { frameOrigin, frameSrc } from './frameUrl';
import type { CaptureRequest } from './types';

export type CaptureOutcome = { png: string; width: number; height: number } | { error: string };

/** An offscreen frame to load: its id (the frame agent's name), address, origin and viewport. */
export type OffscreenSpec = {
  frameId: string;
  src: string;
  origin: string;
  url: string;
  width: number;
  height: number;
  /** Shown as an installed app. */
  installed: boolean;
};

/** An offscreen frame being loaded: its bridge once its page says it is ready, and taking it away. */
export type Offscreen = { ready: Promise<Bridge>; dispose: () => void };

export type CaptureHostDeps = {
  /** The bridge of the frame live on the canvas (`liveFrame`), or null. */
  live: (root: string, frameId: string) => Bridge | null;
  /** A frame on the canvas whose page is still loading (just added, or reloading): its bridge once live, else null. */
  loading: (root: string, frameId: string, signal?: AbortSignal) => Promise<Bridge | null> | null;
  mount: (spec: OffscreenSpec) => Offscreen;
};

const NOT_RUNNING = "The dev server isn't running: call design_server_start.";

const didntLoad = (ms: number) => `The frame didn’t load in ${Math.round(ms / 1000)} s.`;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function within<T>(promise: Promise<T>, ms: number, reason: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(reason)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * Takes the capture `request` asks for: in the live frame when the canvas has one (waiting up to `readyMs` for one
 * still loading there), else in an offscreen frame at the frame's viewport size from the root's design server, which
 * must say it is ready within `readyMs` and goes once the capture is taken or given up. The size answered is in CSS
 * pixels: the frame's own for a whole frame, the PNG's divided by the ratio for an element. Never rejects: a failure is
 * its reason.
 */
export async function serveCapture(
  request: CaptureRequest,
  deps: CaptureHostDeps,
  { readyMs = 10_000, captureMs = 28_000 }: { readyMs?: number; captureMs?: number } = {},
): Promise<CaptureOutcome> {
  const { root, frameId, path, ratio, frame = null, server = null } = request;
  const target = path === null ? ({ kind: 'frame' } as const) : ({ kind: 'element', path } as const);
  const take = async (bridge: Bridge): Promise<CaptureOutcome> => {
    const shot = await captureFrame(bridge, target, ratio, captureMs);
    if (path === null && frame) return { png: shot.png, width: frame.width, height: frame.height };
    return { png: shot.png, width: shot.width / ratio, height: shot.height / ratio };
  };
  // A page that says `ready` while it is asked may have dropped the request (a reload): it is asked once more.
  const takeAgain = async (bridge: Bridge): Promise<CaptureOutcome> => {
    try {
      return await take(bridge);
    } catch (e) {
      if (e instanceof PageLeft) return take(bridge);
      throw e;
    }
  };
  // A frame on the canvas: live, or once its page is (just added, or reloading).
  const onCanvas = async (): Promise<CaptureOutcome | null> => {
    const live = deps.live(root, frameId);
    if (live) return takeAgain(live);
    // Given up on after `readyMs`: the registry lets the waiter go.
    const stop = new AbortController();
    const loading = deps.loading(root, frameId, stop.signal);
    if (!loading) return null;
    const bridge = await within(loading, readyMs, didntLoad(readyMs)).finally(() => stop.abort());
    return bridge ? takeAgain(bridge) : null;
  };
  try {
    const shot = await onCanvas();
    if (shot) return shot;
    if (!frame) return { error: `There is no frame "${frameId}" on that canvas.` };
    const src = frameSrc(server, root, frame.url);
    const origin = frameOrigin(server);
    if (!src || !origin) return { error: NOT_RUNNING };
    const { url, width, height, installed = false } = frame;
    const offscreen = deps.mount({ frameId, src, origin, url, width, height, installed });
    try {
      const bridge = await within(offscreen.ready, readyMs, didntLoad(readyMs));
      return await takeAgain(bridge);
    } finally {
      offscreen.dispose();
    }
  } catch (e) {
    return { error: message(e) };
  }
}

/** Runs tasks one after another, in the order asked; a failed one does not stop the next. */
export function oneAtATime(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>) => {
    const turn = tail.then(task);
    tail = turn.catch(() => null);
    return turn;
  };
}
