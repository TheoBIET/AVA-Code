// How a capture reads the page's images and fonts: what the page shows from another site, a script may only read when
// that site allows it (CORS), and one it cannot read must not cost the whole capture.

/** Where the design proxy hands over another site's image or font (`proxy/mod.rs`). */
export const RESOURCE_PATH = '/__ava/resource';

/** A transparent pixel, in place of an image that could not be read. */
export const BLANK =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** The proxy's address for a resource of another site; null for the page's own, and for anything but http(s). */
export function throughProxy(url: string, page: string): string | null {
  try {
    const { protocol, origin, href } = new URL(url, page);
    if (!/^https?:$/.test(protocol) || origin === new URL(page).origin) return null;
    return `${new URL(page).origin}${RESOURCE_PATH}?url=${encodeURIComponent(href)}`;
  } catch {
    return null;
  }
}

/**
 * Runs `work` with `target.fetch` reading the capture's own requests (those made with `mark` as their options) through
 * the proxy when they are another site's. The page's requests go as they were, and its `fetch` is put back after.
 */
export async function withProxiedReads<T>(
  target: { fetch: typeof fetch },
  page: string,
  mark: RequestInit,
  work: () => Promise<T>,
): Promise<T> {
  const ask = target.fetch;
  const read: typeof fetch = (input, init) => {
    const proxied = init === mark && typeof input === 'string' ? throughProxy(input, page) : null;
    return Reflect.apply(ask, target, proxied ? [proxied, init] : [input, init]);
  };
  target.fetch = read;
  try {
    return await work();
  } finally {
    // Unless the page changed it meanwhile.
    if (target.fetch === read) target.fetch = ask;
  }
}
