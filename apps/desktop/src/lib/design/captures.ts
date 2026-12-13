// Talking to a live frame: the bridge a frame's view hands out (`components/design/useFrameBridge.ts`), and a capture
// asked of its frame agent.
import type { CanvasMessage, CaptureTarget, ElementFacts, FrameMessage } from './protocol';
import type { Frame } from './types';

/** A message for a frame agent, without the envelope the bridge adds. */
export type CanvasOutgoing = CanvasMessage extends infer M
  ? M extends unknown
    ? Omit<M, 'protocol' | 'frameId'>
    : never
  : never;

/** A live frame: send its agent a message, hear what it says (only messages checked to come from that frame). */
export type Bridge = {
  send(message: CanvasOutgoing): void;
  on(listener: (message: FrameMessage) => void): () => void;
};

export type Captured = { png: string; width: number; height: number };

/** A page said `ready` before answering (it may be a new one): the request is asked again. */
export class PageLeft extends Error {
  constructor() {
    super('The page went away before it was captured.');
    this.name = 'PageLeft';
  }
}

/**
 * Asks the frame agent for a PNG of the frame's viewport or of an element, at `ratio` device pixels per CSS pixel:
 * its base64 and pixel size, or the agent's reason, `PageLeft` when a page says `ready` first, or a timeout.
 */
export function captureFrame(
  bridge: Bridge,
  target: CaptureTarget,
  ratio: number,
  timeoutMs = 20_000,
): Promise<Captured> {
  const requestId = crypto.randomUUID();
  return new Promise<Captured>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`The frame didn’t answer in ${Math.max(1, Math.round(timeoutMs / 1000))} s.`));
    }, timeoutMs);
    const off = bridge.on((message) => {
      if (message.type === 'captured' && message.requestId === requestId) {
        clearTimeout(timer);
        off();
        resolve({ png: message.png, width: message.width, height: message.height });
      } else if (message.type === 'captureFailed' && message.requestId === requestId) {
        clearTimeout(timer);
        off();
        reject(new Error(message.reason));
      } else if (message.type === 'ready') {
        // A page said it is ready: a new one (a reload, a link followed), or the same one again (a React app once
        // mounted). The request may be lost either way: it is asked again.
        clearTimeout(timer);
        off();
        reject(new PageLeft());
      }
    });
    bridge.send({ type: 'capture', requestId, target, ratio });
  });
}

/** A PNG's base64 (as the frame agent sends it) as bytes, for `designMediaSave`. */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * The file name of an export, without its extension: the frame's name, the element's component (else its tag) after a
 * dash, and `@2x` at twice the size: `B · Steps — PayButton@2x`.
 */
export function exportName(frame: Frame, facts: Pick<ElementFacts, 'component' | 'tag'> | null, ratio: 1 | 2): string {
  const what = facts ? (facts.component ?? facts.tag) : null;
  return `${frame.name}${what ? ` — ${what}` : ''}${ratio === 2 ? '@2x' : ''}`;
}

/** What a frame agent is told as its page says `ready`: the canvas's zoom, the pointer's mode, the elements to track. */
export type AgentSetup = {
  zoom: number;
  mode: 'select' | 'interact' | 'comment';
  anchors: { id: string; path: string }[];
};

/**
 * Tells the agent of every page the frame loads (`ready`: the first one, a reload, a link followed) the canvas's
 * current setup, as `setup` reads it then: a new page knows nothing of the previous one's. Returns the unsubscribe.
 */
export function greetOnReady(bridge: Bridge, setup: () => AgentSetup): () => void {
  return bridge.on((message) => {
    if (message.type !== 'ready') return;
    const { zoom, mode, anchors } = setup();
    bridge.send({ type: 'zoom', zoom });
    bridge.send({ type: 'mode', mode });
    bridge.send({ type: 'track', anchors });
  });
}
