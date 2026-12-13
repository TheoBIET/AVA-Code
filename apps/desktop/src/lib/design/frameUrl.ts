// Where a frame loads its page: the design server's proxy for the folder the canvas shows, or, in the browser demo
// (`pnpm dev:web`), the static Halden Store pages in `public/design-demo/halden-store/`.
import type { ServerStatus } from './types';

/** The proxy the browser demo's fake server says it has: frames load the static demo pages. */
export const DEMO_PROXY = 'demo';
const DEMO_ROOT = '/design-demo/halden-store';
const MAX_URL = 2048;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** A path of the app as the canvas keeps it: one leading `/`, no space or control character (as Rust's `url_ok`). */
function isPath(url: string): boolean {
  // oxlint-disable-next-line no-control-regex -- control characters are what is refused.
  return url.startsWith('/') && !url.startsWith('//') && url.length <= MAX_URL && !/[\s\u0000-\u001f\u007f]/.test(url);
}

const trimSlash = (url: string) => url.replace(/\/+$/, '');

/**
 * The sandbox of every iframe that shows a page of the app (on the canvas and offscreen for captures). The page keeps
 * its scripts and its own origin (the proxy's, never AVA's: storage, cookies, HMR and the frame agent work as in a
 * tab), forms, modals, downloads and popups (opened as normal windows), but never navigates AVA's window: a
 * `target="_top"` link, an OAuth redirect or `top.location = …` would otherwise take the whole app away.
 */
export const FRAME_SANDBOX = [
  'allow-scripts',
  'allow-same-origin',
  'allow-forms',
  'allow-popups',
  'allow-popups-to-escape-sandbox',
  'allow-modals',
  'allow-downloads',
  'allow-pointer-lock',
  'allow-storage-access-by-user-activation',
].join(' ');

/**
 * The address a frame of `root` loads for `url`: null unless the server is running, has a proxy and serves `root` (a
 * server of another session's folder never shows in this canvas). Built from the status each time: a restarted
 * server's proxy has another port.
 */
export function frameSrc(server: ServerStatus | null, root: string, url: string): string | null {
  if (!server || server.state !== 'running' || !server.proxy || server.folder !== root || !isPath(url)) return null;
  if (server.proxy === DEMO_PROXY) return demoSrc(url);
  return trimSlash(server.proxy) + url;
}

/** The origin a frame's messages come from: the proxy's, or this page's own for the browser demo. */
export function frameOrigin(server: ServerStatus | null): string | null {
  if (!server?.proxy) return null;
  if (server.proxy === DEMO_PROXY) return 'location' in globalThis ? globalThis.location.origin : null;
  try {
    return new URL(server.proxy).origin;
  } catch {
    return null;
  }
}

/** The demo page of a route: `/` is `index.html`, `/variants/checkout-b?step=2` is `variants/checkout-b.html?step=2`. */
export function demoSrc(url: string): string {
  const cut = url.search(/[?#]/);
  const path = cut < 0 ? url : url.slice(0, cut);
  const rest = cut < 0 ? '' : url.slice(cut);
  const route = trimSlash(path);
  const file = route === '' ? '/index' : route;
  return `${DEMO_ROOT}${file.endsWith('.html') ? file : `${file}.html`}${rest}`;
}

/** Whether two origins are the same server, `localhost` and `127.0.0.1` on the same port being one. */
function sameServer(a: URL, b: URL): boolean {
  if (a.origin === b.origin) return true;
  return a.protocol === b.protocol && a.port === b.port && LOOPBACK.has(a.hostname) && LOOPBACK.has(b.hostname);
}

/**
 * The path a frame shows for what was typed: a path (`/checkout`, or `checkout`), or a full address of the app's own
 * server (`upstream`) cut to its path, query and hash. Another site's address is null: a frame only shows the app.
 */
export function framePath(input: string, upstream: string | null): string | null {
  const text = input.trim();
  if (text === '' || text.startsWith('//')) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (!upstream) return null;
    try {
      const url = new URL(text);
      if (!sameServer(url, new URL(upstream))) return null;
      const path = url.pathname + url.search + url.hash;
      return isPath(path) ? path : null;
    } catch {
      return null;
    }
  }
  const path = text.startsWith('/') ? text : `/${text}`;
  return isPath(path) ? path : null;
}

/** The page on the dev server itself, for "Open in the browser"; null when the server's address is not known. */
export function realUrl(server: ServerStatus | null, url: string): string | null {
  if (!server?.upstream || !isPath(url)) return null;
  return trimSlash(server.upstream) + url;
}
