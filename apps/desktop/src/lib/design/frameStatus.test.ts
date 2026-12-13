import { describe, expect, test } from 'vitest';

import { type FrameStatus, nextFrameStatus, READY_MS } from './frameStatus';

const loading = (url = '/cart'): FrameStatus => ({ kind: 'loading', url, since: 0 });

describe('nextFrameStatus', () => {
  test('a load without ready within 5 s is "left"', () => {
    let s = nextFrameStatus({ kind: 'loading', url: '/cart', since: 0 }, { type: 'load', at: 0 });
    s = nextFrameStatus(s, { type: 'tick', at: 5001 });
    expect(s.kind).toBe('left');
    expect(nextFrameStatus(s, { type: 'ready', url: '/cart', at: 6000 }).kind).toBe('live');
  });

  test('waits for a slow first load as long as it takes', () => {
    expect(READY_MS).toBe(5000);
    expect(nextFrameStatus(loading(), { type: 'tick', at: 60_000 }).kind).toBe('loading');
  });

  test('the load of the page that said ready keeps it live', () => {
    let s = nextFrameStatus(loading(), { type: 'ready', url: '/cart', at: 100 });
    expect(s).toMatchObject({ kind: 'live', url: '/cart' });
    s = nextFrameStatus(s, { type: 'load', at: 9000 });
    s = nextFrameStatus(s, { type: 'tick', at: 20_000 });
    expect(s.kind).toBe('live');
  });

  test('a ready right after its own load (messages crossed) pairs with it', () => {
    let s = nextFrameStatus(loading(), { type: 'load', at: 100 });
    s = nextFrameStatus(s, { type: 'ready', url: '/cart', at: 110 });
    expect(s.kind).toBe('live');
    // The next load is another page: without a ready it has left the app.
    s = nextFrameStatus(s, { type: 'load', at: 30_000 });
    expect(s.kind).toBe('loading');
    expect(nextFrameStatus(s, { type: 'tick', at: 35_001 }).kind).toBe('left');
  });

  test('a React page saying ready again on its load stays paired', () => {
    let s = nextFrameStatus(loading(), { type: 'ready', url: '/cart', at: 100 });
    s = nextFrameStatus(s, { type: 'load', at: 400 });
    s = nextFrameStatus(s, { type: 'ready', url: '/cart', at: 420 });
    s = nextFrameStatus(s, { type: 'load', at: 30_000 });
    expect(s.kind).toBe('loading');
  });

  test('a page of the app after another says ready before its load', () => {
    let s = nextFrameStatus(loading(), { type: 'ready', url: '/cart', at: 100 });
    s = nextFrameStatus(s, { type: 'load', at: 400 });
    s = nextFrameStatus(s, { type: 'ready', url: '/checkout', at: 10_000 });
    s = nextFrameStatus(s, { type: 'load', at: 10_300 });
    s = nextFrameStatus(s, { type: 'tick', at: 30_000 });
    expect(s).toMatchObject({ kind: 'live', url: '/checkout' });
  });

  test('navigation inside the app follows the url', () => {
    let s = nextFrameStatus(loading(), { type: 'ready', url: '/cart', at: 100 });
    s = nextFrameStatus(s, { type: 'navigated', url: '/checkout?step=2', at: 200 });
    expect(s).toMatchObject({ kind: 'live', url: '/checkout?step=2' });
  });

  test('the proxy’s "isn’t answering" page is an error, its load included', () => {
    let s = nextFrameStatus(loading(), { type: 'down', at: 100 });
    expect(s.kind).toBe('error');
    expect(s.message).toMatch(/isn.t answering/);
    s = nextFrameStatus(s, { type: 'load', at: 200 });
    s = nextFrameStatus(s, { type: 'tick', at: 10_000 });
    expect(s.kind).toBe('error');
    // The page retries; the app is back.
    s = nextFrameStatus(s, { type: 'ready', url: '/cart', at: 12_000 });
    expect(s.kind).toBe('live');
  });

  test('an error keeps a live page live and fails a loading one', () => {
    const live = nextFrameStatus(loading(), { type: 'ready', url: '/cart', at: 100 });
    const kept = nextFrameStatus(live, { type: 'error', message: 'x is undefined', at: 200 });
    expect(kept).toMatchObject({ kind: 'live', message: 'x is undefined' });
    expect(nextFrameStatus(loading(), { type: 'error', message: 'refused', at: 200 })).toMatchObject({
      kind: 'error',
      message: 'refused',
    });
  });

  test('a tick that changes nothing returns the same status', () => {
    const s = loading();
    expect(nextFrameStatus(s, { type: 'tick', at: 1 })).toBe(s);
  });
});
