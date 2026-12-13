import { type RefObject, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { acceptsFrameMessage } from '@/lib/design/acceptMessage';
import type { Bridge, CanvasOutgoing } from '@/lib/design/captures';
import { FrameRegistry } from '@/lib/design/frameRegistry';
import { type FrameEvent, frameLoading, type FrameStatus, nextFrameStatus } from '@/lib/design/frameStatus';
import type { Point } from '@/lib/design/geometry';
import { type FrameMessage, PROTOCOL } from '@/lib/design/protocol';

export type { Bridge } from '@/lib/design/captures';

/** The frames on screen, by root and frame id, and whether their page is live (Task 13). */
const frames = new FrameRegistry();

/** The bridge of a frame of `root` whose page is live in the canvas (its agent said `ready`), or null. */
export function liveFrame(root: string, frameId: string): Bridge | null {
  return frames.live(root, frameId);
}

/** A frame of `root` on the canvas: its bridge once its page is live (null if it goes first); null when not there. */
export function whenLive(root: string, frameId: string): Promise<Bridge | null> | null {
  return frames.whenLive(root, frameId);
}

/** Re-renders as frames come and go live, so what reads `liveFrame` while rendering stays true. */
export function useLiveFrames(): number {
  return useSyncExternalStore(
    (listener) => frames.subscribe(listener),
    () => frames.version(),
  );
}

/** How often a frame that is loading checks whether its page is the app's (`READY_MS`). */
const TICK_MS = 1000;

/**
 * The canvas's side of a frame's postMessage protocol. A message counts only when it comes from that iframe's window
 * (`event.source`), from the frame's origin (the proxy's, or this page's in the browser demo), parses
 * (`parseFrameMessage`) and names this frame, the iframe still carrying that frame's name. It keeps the frame's status
 * (`nextFrameStatus`, from the iframe's `load` and the agent's messages) and the page's scroll; `send` posts to the
 * agent at the frame's origin only. `src` is the address loaded (null while the frame shows its thumbnail): a new one
 * starts over at `loading`. Registered while it has an address, and live for `liveFrame` while its page is. The bridge returned is stable for the frame.
 */
export function useFrameBridge(
  frameId: string,
  iframe: RefObject<HTMLIFrameElement | null>,
  origin: string | null,
  { src, url, root }: { src: string | null; url: string; root?: string },
): { bridge: Bridge; status: FrameStatus; scroll: Point } {
  const [status, setStatus] = useState<FrameStatus>(() => frameLoading(url, Date.now()));
  const [scroll, setScroll] = useState<Point>({ x: 0, y: 0 });
  const listeners = useRef(new Set<(message: FrameMessage) => void>());
  const originRef = useRef(origin);
  originRef.current = origin;

  const bridge = useMemo<Bridge>(
    () => ({
      send(message: CanvasOutgoing) {
        const target = iframe.current?.contentWindow;
        const to = originRef.current;
        if (!target || !to) return;
        try {
          target.postMessage({ protocol: PROTOCOL, frameId, ...message }, to);
        } catch {
          // The frame went away, or shows another site: nothing to tell it.
        }
      },
      on(listener) {
        listeners.current.add(listener);
        return () => {
          listeners.current.delete(listener);
        };
      },
    }),
    [frameId, iframe],
  );

  // A new address: the page starts over.
  useEffect(() => {
    if (src === null) return;
    setStatus(frameLoading(url, Date.now()));
    setScroll({ x: 0, y: 0 });
    // `url` changes with `src`: the page loaded is what the status says it asked for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  // The iframe's loads and the agent's messages.
  useEffect(() => {
    const el = iframe.current;
    if (src === null || !el) return;
    const feed = (event: FrameEvent) => setStatus((s) => nextFrameStatus(s, event));
    const onLoad = () => feed({ type: 'load', at: Date.now() });
    const onMessage = (event: MessageEvent) => {
      const message = acceptsFrameMessage(event, el, origin, frameId);
      if (!message) return;
      const at = Date.now();
      switch (message.type) {
        case 'ready':
          feed({ type: 'ready', url: message.url, at });
          break;
        case 'down':
          feed({ type: 'down', at });
          break;
        case 'navigated':
          feed({ type: 'navigated', url: message.url, at });
          break;
        case 'error':
          feed({ type: 'error', message: message.message, at });
          break;
        case 'scroll':
          setScroll({ x: message.x, y: message.y });
          break;
        default:
          break;
      }
      for (const listener of [...listeners.current]) listener(message);
    };
    el.addEventListener('load', onLoad);
    window.addEventListener('message', onMessage);
    return () => {
      el.removeEventListener('load', onLoad);
      window.removeEventListener('message', onMessage);
    };
  }, [src, origin, frameId, iframe]);

  // A page that loaded and never said it is the app's has left it.
  const loading = status.kind === 'loading';
  useEffect(() => {
    if (!loading || src === null) return;
    const timer = window.setInterval(
      () => setStatus((s) => nextFrameStatus(s, { type: 'tick', at: Date.now() })),
      TICK_MS,
    );
    return () => window.clearInterval(timer);
  }, [loading, src]);

  // On screen while it has an address; live (for captures and selection) only while its page is.
  const live = status.kind === 'live';
  useEffect(() => {
    if (!root || src === null) return;
    frames.set(root, frameId, bridge, live);
  }, [root, frameId, src, bridge, live]);
  useEffect(() => {
    if (!root || src === null) return;
    return () => frames.remove(root, frameId, bridge);
  }, [root, frameId, src, bridge]);

  // `bridge` stays the same object for the frame: effects that talk to the page key on it, not on the status.
  return { bridge, status, scroll };
}
