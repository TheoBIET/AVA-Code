import { describe, expect, test } from 'vitest';

import { demoSrc, FRAME_SANDBOX, framePath, frameSrc, realUrl } from './frameUrl';
import type { ServerStatus } from './types';

const running = (over: Partial<ServerStatus> = {}): ServerStatus => ({
  state: 'running',
  folder: '/s/feat-a',
  command: 'pnpm dev',
  upstream: 'http://localhost:3000',
  proxy: 'http://127.0.0.1:51000',
  terminal: 3,
  log: [],
  error: null,
  exitCode: null,
  ...over,
});

describe('frameSrc', () => {
  test('frameSrc refuses a server of another folder', () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the brief's partial status.
    const s = { state: 'running', folder: '/s/feat-a', proxy: 'http://127.0.0.1:51000' } as ServerStatus;
    expect(frameSrc(s, '/s/feat-a', '/cart?x=1')).toBe('http://127.0.0.1:51000/cart?x=1');
    expect(frameSrc(s, '/s/feat-b', '/cart')).toBeNull();
    expect(frameSrc({ ...s, state: 'exited' }, '/s/feat-a', '/cart')).toBeNull();
  });

  test('needs a server, a proxy and a path', () => {
    expect(frameSrc(null, '/s/feat-a', '/cart')).toBeNull();
    expect(frameSrc(running({ state: 'starting' }), '/s/feat-a', '/cart')).toBeNull();
    expect(frameSrc(running({ proxy: null }), '/s/feat-a', '/cart')).toBeNull();
    expect(frameSrc(running(), '/s/feat-a', '//evil.example/x')).toBeNull();
    expect(frameSrc(running(), '/s/feat-a', 'https://evil.example/x')).toBeNull();
  });

  test('follows the proxy of a restarted server', () => {
    expect(frameSrc(running({ proxy: 'http://127.0.0.1:52000' }), '/s/feat-a', '/')).toBe('http://127.0.0.1:52000/');
  });

  test('the browser demo maps routes to its static pages', () => {
    expect(frameSrc(running({ proxy: 'demo' }), '/s/feat-a', '/checkout')).toBe(
      '/design-demo/halden-store/checkout.html',
    );
  });
});

describe('framePath', () => {
  test('framePath keeps the app’s own pages only', () => {
    expect(framePath('checkout', 'http://localhost:3000')).toBe('/checkout');
    expect(framePath('http://localhost:3000/a?b=1#c', 'http://localhost:3000')).toBe('/a?b=1#c');
    expect(framePath('https://stripe.com/x', 'http://localhost:3000')).toBeNull();
  });

  test('takes a path as it is and refuses what is not one', () => {
    expect(framePath('  /cart?x=1 ', null)).toBe('/cart?x=1');
    expect(framePath('', 'http://localhost:3000')).toBeNull();
    expect(framePath('//evil.example/x', 'http://localhost:3000')).toBeNull();
    expect(framePath('/a b', null)).toBeNull();
    expect(framePath('http://localhost:3000/x', null)).toBeNull();
  });

  test('localhost and 127.0.0.1 on the same port are the same server', () => {
    expect(framePath('http://127.0.0.1:3000/cart', 'http://localhost:3000')).toBe('/cart');
    expect(framePath('http://127.0.0.1:4000/cart', 'http://localhost:3000')).toBeNull();
  });
});

describe('demoSrc', () => {
  test('demoSrc maps routes to the demo pages', () => {
    expect(demoSrc('/')).toBe('/design-demo/halden-store/index.html');
    expect(demoSrc('/variants/checkout-b?step=2')).toBe('/design-demo/halden-store/variants/checkout-b.html?step=2');
  });

  test('keeps a hash and drops a trailing slash', () => {
    expect(demoSrc('/cart/#items')).toBe('/design-demo/halden-store/cart.html#items');
    expect(demoSrc('/?ref=mail')).toBe('/design-demo/halden-store/index.html?ref=mail');
  });
});

test('realUrl opens the dev server itself', () => {
  expect(realUrl(running(), '/cart?x=1')).toBe('http://localhost:3000/cart?x=1');
  expect(realUrl(running({ upstream: 'http://localhost:3000/' }), '/cart')).toBe('http://localhost:3000/cart');
  expect(realUrl(running({ upstream: null }), '/cart')).toBeNull();
  expect(realUrl(null, '/cart')).toBeNull();
});

describe('FRAME_SANDBOX', () => {
  test('a framed page runs as a page of its own origin but cannot navigate AVA’s window', () => {
    const tokens = FRAME_SANDBOX.split(' ');
    // Scripts and its own origin (storage, cookies, HMR, the agent's checks), forms, popups out of the sandbox.
    for (const needed of ['allow-scripts', 'allow-same-origin', 'allow-forms', 'allow-popups', 'allow-modals']) {
      expect(tokens).toContain(needed);
    }
    expect(tokens).toContain('allow-popups-to-escape-sandbox');
    expect(tokens.filter((t) => t.startsWith('allow-top-navigation'))).toEqual([]);
  });
});
