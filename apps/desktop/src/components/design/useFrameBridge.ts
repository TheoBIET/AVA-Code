import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';

import type { Bridge, CanvasOutgoing } from '@/lib/design/captures';
import { type FrameEvent, frameLoading, type FrameStatus, nextFrameStatus } from '@/lib/design/frameStatus';
import type { Point } from '@/lib/design/geometry';
import { type FrameMessage, frameIdFromName, parseFrameMessage, PROTOCOL } from '@/lib/design/protocol';

export type { Bridge } from '@/lib/design/captures';

/** The live frames on screen, by root and frame id: a capture asked by an agent goes through one (Task 13). */
const registry = new Map<string, Bridge>();
const keyOf = (root: string, frameId: string) => `${root}\n${frameId}`;

/** The bridge of a frame of `root` whose page is live in the canvas, or null. */
export function liveFrame(root: string, frameId: string): Bridge | null {
  return registry.get(keyOf(root, frameId)) ?? null;
}

/** How often a frame that is loading checks whether its page is the app's (`READY_MS`). */
const TICK_MS = 1000;

/**
 * The canvas's side of a frame's postMessage protocol. A message counts only when it comes from that iframe's window
 * (`event.source`), from the frame's origin (the proxy's, or this page's in the browser demo), parses
 * (`parseFrameMessage`) and names this frame, the iframe still carrying that frame's name. It keeps the frame's status
 * (`nextFrameStatus`, from the iframe's `load` and the agent's messages) and the page's scroll; `send` posts to the
 * agent at the frame's origin only. `src` is the address loaded (null while the frame shows its thumbnail): a new one
 * starts over at `loading`. Registered for `liveFrame` while it is loaded.
 */
export function useFrameBridge(
  frameId: string,
  iframe: RefObject<HTMLIFrameElement | null>,
  origin: string | null,
  { src, url, root }: { src: string | null; url: string; root?: string },
): Bridge & { status: FrameStatus; scroll: Point } {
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
      if (!origin || event.origin !== origin || event.source === null || event.source !== el.contentWindow) return;
      if (frameIdFromName(el.name) !== frameId) return;
      const message = parseFrameMessage(event.data);
      if (!message || message.frameId !== frameId) return;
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

  useEffect(() => {
    if (!root || src === null) return;
    const key = keyOf(root, frameId);
    registry.set(key, bridge);
    return () => {
      if (registry.get(key) === bridge) registry.delete(key);
    };
  }, [root, frameId, src, bridge]);

  return useMemo(() => ({ ...bridge, status, scroll }), [bridge, status, scroll]);
}
