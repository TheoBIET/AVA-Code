import { expect, it, vi } from 'vitest';

import { throughProxy, withProxiedReads } from './resources';

const PAGE = 'http://127.0.0.1:5000/fr?x=1';

it("throughProxy sends another site's resource through the proxy, and leaves the page's own", () => {
  expect(throughProxy('https://cdn.test/a.webp?w=2', PAGE)).toBe(
    'http://127.0.0.1:5000/__ava/resource?url=https%3A%2F%2Fcdn.test%2Fa.webp%3Fw%3D2',
  );
  expect(throughProxy('http://localhost:9080/a.png', PAGE)).toContain('/__ava/resource?url=');
  expect(throughProxy('/_next/image?url=a', PAGE)).toBeNull();
  expect(throughProxy('blob:http://127.0.0.1:5000/1', PAGE)).toBeNull();
  expect(throughProxy('http://[', PAGE)).toBeNull();
});

it("withProxiedReads only diverts the capture's own requests, then puts fetch back", async () => {
  const ask = vi.fn<typeof fetch>().mockResolvedValue(new Response(''));
  const target = { fetch: ask as typeof fetch };
  const mark = {};
  await withProxiedReads(target, PAGE, mark, async () => {
    await target.fetch('https://cdn.test/a.png', mark);
    await target.fetch('https://api.test/data', {});
    await target.fetch('/own.png', mark);
  });
  expect(ask.mock.calls.map(([url]) => url)).toEqual([
    'http://127.0.0.1:5000/__ava/resource?url=https%3A%2F%2Fcdn.test%2Fa.png',
    'https://api.test/data',
    '/own.png',
  ]);
  expect(target.fetch).toBe(ask);

  await expect(withProxiedReads(target, PAGE, mark, () => Promise.reject(new Error('no')))).rejects.toThrow('no');
  expect(target.fetch).toBe(ask);
});
