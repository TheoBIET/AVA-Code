import { describe, expect, test, vi } from 'vitest';

import type { Bridge } from './captures';
import { FrameRegistry } from './frameRegistry';

const bridge = (): Bridge => ({ send: () => {}, on: () => () => {} });

describe('FrameRegistry', () => {
  test('a frame counts as live only while its page says it is', () => {
    const frames = new FrameRegistry();
    const b = bridge();
    frames.set('/shop', 'b', b, false);
    expect(frames.live('/shop', 'b')).toBeNull();
    frames.set('/shop', 'b', b, true);
    expect(frames.live('/shop', 'b')).toBe(b);
    // A reload: loading again.
    frames.set('/shop', 'b', b, false);
    expect(frames.live('/shop', 'b')).toBeNull();
    expect(frames.live('/other', 'b')).toBeNull();
  });

  test('whenLive waits for a loading frame, and gives null when it goes', async () => {
    const frames = new FrameRegistry();
    expect(frames.whenLive('/shop', 'b')).toBeNull();
    const b = bridge();
    frames.set('/shop', 'b', b, false);
    const ready = frames.whenLive('/shop', 'b');
    frames.set('/shop', 'b', b, true);
    await expect(ready).resolves.toBe(b);
    await expect(frames.whenLive('/shop', 'b')).resolves.toBe(b);

    frames.set('/shop', 'c', bridge(), false);
    const never = frames.whenLive('/shop', 'c');
    frames.remove('/shop', 'c');
    await expect(never).resolves.toBeNull();
  });

  test('a waiter given up on is let go, not kept until the frame loads', async () => {
    const frames = new FrameRegistry();
    const b = bridge();
    frames.set('/shop', 'b', b, false);
    const stop = new AbortController();
    const waiting = frames.whenLive('/shop', 'b', stop.signal);
    stop.abort();
    await expect(waiting).resolves.toBeNull();
    expect(frames.waiting('/shop', 'b')).toBe(0);
    // An already aborted signal waits for nothing.
    await expect(frames.whenLive('/shop', 'b', stop.signal)).resolves.toBeNull();
    expect(frames.waiting('/shop', 'b')).toBe(0);
  });

  test('another bridge of the same frame is not removed by the old one', () => {
    const frames = new FrameRegistry();
    const old = bridge();
    const next = bridge();
    frames.set('/shop', 'b', old, true);
    frames.set('/shop', 'b', next, true);
    frames.remove('/shop', 'b', old);
    expect(frames.live('/shop', 'b')).toBe(next);
  });

  test('listeners hear every change', () => {
    const frames = new FrameRegistry();
    const heard = vi.fn();
    const off = frames.subscribe(heard);
    const v = frames.version();
    frames.set('/shop', 'b', bridge(), true);
    expect(heard).toHaveBeenCalledOnce();
    expect(frames.version()).toBeGreaterThan(v);
    off();
    frames.remove('/shop', 'b');
    expect(heard).toHaveBeenCalledOnce();
  });
});
