// When a page is done showing itself: an app that reads its data in the browser is still a skeleton once it has loaded.

export type Page = {
  /** Its `load` event passed. */
  loaded: () => boolean;
  /** Its requests still waiting for an answer (`countRequests`). */
  pending: () => number;
  /** When its DOM last changed. */
  changedAt: () => number;
  now: () => number;
  wait: (ms: number) => Promise<void>;
};

const STEP_MS = 50;

/**
 * Waits until the page has loaded, has no request under way and has not changed for `quietMs`; at most `maxMs`, so a
 * page that never rests (a ticker, a long poll) is captured as it is.
 */
export async function untilQuiet(page: Page, { quietMs, maxMs }: { quietMs: number; maxMs: number }): Promise<void> {
  const start = page.now();
  // Rest counts from the last time the page was seen loading, waiting for an answer or changing.
  let busyAt = start;
  while (page.now() - start < maxMs) {
    if (!page.loaded() || page.pending() > 0) busyAt = page.now();
    if (page.now() - Math.max(busyAt, page.changedAt()) >= quietMs) return;
    await page.wait(STEP_MS);
  }
}

type Requests = { fetch: typeof fetch; XMLHttpRequest?: typeof XMLHttpRequest };

/** Counts the requests the page makes from now on (`fetch` and XHR), as they start and settle, and changes none. */
export function countRequests(target: Requests): () => number {
  let pending = 0;
  const { fetch: ask } = target;
  if (typeof ask === 'function') {
    target.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
      const answer = Reflect.apply(ask, this ?? target, args);
      pending++;
      const settled = () => void pending--;
      answer.then(settled, settled);
      return answer;
    };
  }
  const { prototype: xhr } = target.XMLHttpRequest ?? {};
  if (xhr) {
    const { send } = xhr;
    xhr.send = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
      // Sent first: a call that throws is the page's, and never counted.
      Reflect.apply(send, this, args);
      if (this.readyState === 4) return;
      pending++;
      this.addEventListener('loadend', () => void pending--, { once: true });
    };
  }
  return () => pending;
}
