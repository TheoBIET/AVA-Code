import { expect, it, vi } from 'vitest';

import { countRequests, untilQuiet, type Page } from './quiet';

/** A page on a clock of its own: `at` says what it is like at each moment. */
function page(
  at: (ms: number) => { loaded?: boolean; pending?: number; changedAt?: number },
): Page & { clock: number } {
  const p = {
    clock: 0,
    loaded: () => at(p.clock).loaded ?? true,
    pending: () => at(p.clock).pending ?? 0,
    changedAt: () => at(p.clock).changedAt ?? -Infinity,
    now: () => p.clock,
    wait: (ms: number) => {
      p.clock += ms;
      return Promise.resolve();
    },
  };
  return p;
}
const LIMITS = { quietMs: 500, maxMs: 6000 };

it('a page at rest is waited for only as long as it takes to tell', async () => {
  const p = page(() => ({}));
  await untilQuiet(p, LIMITS);
  expect(p.clock).toBe(500);
});

it('a page that loads, asks for its data, then shows it, is captured after that', async () => {
  const p = page((ms) => ({
    loaded: ms >= 800,
    pending: ms >= 900 && ms < 2000 ? 1 : 0,
    changedAt: ms >= 2050 ? 2050 : -Infinity,
  }));
  await untilQuiet(p, LIMITS);
  expect(p.clock).toBe(2550);
});

it('a page that never rests is captured at the limit', async () => {
  const ticking = page((ms) => ({ changedAt: ms }));
  await untilQuiet(ticking, LIMITS);
  expect(ticking.clock).toBe(6000);
  const polling = page(() => ({ pending: 1 }));
  await untilQuiet(polling, LIMITS);
  expect(polling.clock).toBe(6000);
});

it('countRequests counts a fetch until it settles, and hands the page the same answer', async () => {
  let answer!: (r: Response) => void;
  const first = new Promise<Response>((resolve) => (answer = resolve));
  const ask = vi.fn<typeof fetch>().mockReturnValueOnce(first).mockRejectedValueOnce(new Error('offline'));
  const target = { fetch: ask as typeof fetch };
  const pending = countRequests(target);

  const got = target.fetch('/a', { method: 'POST' });
  expect(ask).toHaveBeenCalledWith('/a', { method: 'POST' });
  expect(got).toBe(first);
  expect(pending()).toBe(1);
  answer(new Response('ok'));
  await got;
  expect(pending()).toBe(0);

  await expect(target.fetch('/b')).rejects.toThrow('offline');
  expect(pending()).toBe(0);
});

it('countRequests counts an XHR until it ends', () => {
  class Xhr extends EventTarget {
    readyState = 1;
    sent: unknown = null;
    send(body?: unknown) {
      this.sent = body;
    }
  }
  const pending = countRequests({ fetch, XMLHttpRequest: Xhr as unknown as typeof XMLHttpRequest });
  const xhr = new Xhr();
  xhr.send('body');
  expect(xhr.sent).toBe('body');
  expect(pending()).toBe(1);
  xhr.dispatchEvent(new Event('loadend'));
  expect(pending()).toBe(0);
});
