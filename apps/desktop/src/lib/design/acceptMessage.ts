// The canvas's check on every message a frame posts: a page can post anything, to anyone.
import { type FrameMessage, frameIdFromName, parseFrameMessage } from './protocol';

/**
 * The message of frame `frameId`, or null. It counts only when it comes from that iframe's own window, from the frame's
 * origin (the proxy's, or this page's in the browser demo), the iframe still carries the frame's name, and it parses
 * as a message of that frame.
 */
export function acceptsFrameMessage(
  event: { origin: string; source: unknown; data: unknown },
  el: { contentWindow: unknown; name: string },
  origin: string | null,
  frameId: string,
): FrameMessage | null {
  if (!origin || event.origin !== origin) return null;
  if (event.source === null || event.source !== el.contentWindow) return null;
  if (frameIdFromName(el.name) !== frameId) return null;
  const message = parseFrameMessage(event.data);
  return message && message.frameId === frameId ? message : null;
}
