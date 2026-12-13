// Talking to a live frame: the bridge a frame's view hands out (`components/design/useFrameBridge.ts`), and a capture
// asked of its frame agent.
import type { CanvasMessage, CaptureTarget, FrameMessage } from './protocol';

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

/**
 * Asks the frame agent for a PNG of the frame's viewport or of an element, at `ratio` device pixels per CSS pixel:
 * its base64 and pixel size, or the agent's reason, or a timeout.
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
