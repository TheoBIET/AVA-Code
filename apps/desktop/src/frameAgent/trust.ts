// Who the frame agent talks to. The proxy lets any site frame the user's app, so the agent answers only a parent whose
// origin is AVA's own: the list the proxy stamps on the agent's script tag (`data-parents`), or the page's own origin
// (a same-origin canvas, as the browser demo's static pages are).

const MAX_PARENTS = 8;
const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^\s/?#@]+$/;

/** The origins in a `data-parents` attribute: whitespace-separated `scheme://host[:port]`, anything else dropped. */
export function parseParents(value: string | null | undefined): string[] {
  const out: string[] = [];
  for (const item of (value ?? '').toLowerCase().split(/\s+/)) {
    if (out.length >= MAX_PARENTS) break;
    if (ORIGIN.test(item) && !out.includes(item)) out.push(item);
  }
  return out;
}

/** Whether a message from `origin` may drive the agent. */
export function isAllowed(origin: string, parents: readonly string[], own: string): boolean {
  if (!origin || origin === 'null') return false;
  return parents.includes(origin) || origin === own;
}

/** The origins `ready` may be posted to before the parent's origin is known: only those a target origin can name. */
export function candidates(parents: readonly string[], own: string): string[] {
  const all = own && own !== 'null' ? [...parents, own] : [...parents];
  return [...new Set(all)].filter((origin) => /^https?:\/\//.test(origin));
}

/**
 * The target origin for replies to a parent whose origin has been verified. A custom scheme (`tauri://localhost`) is
 * not a target origin every engine accepts, so it gets `'*'`: safe once verified, as a document's parent cannot change
 * while the document lives.
 */
export function replyTarget(verified: string): string {
  return /^https?:\/\//.test(verified) ? verified : '*';
}
