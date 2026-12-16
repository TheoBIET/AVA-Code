import { afterEach, describe, expect, test, vi } from 'vitest';

import { type CaptureHostDeps, oneAtATime, type OffscreenSpec, serveCapture } from './captureHost';
import type { Bridge } from './captures';
import { type FrameMessage, PROTOCOL } from './protocol';
import type { CaptureRequest, ServerStatus } from './types';

const env = { protocol: PROTOCOL, frameId: 'b' } as const;

/** A bridge whose page answers every capture as `answer` says (never, for null). */
function fakeBridge(answer: ((requestId: string) => FrameMessage) | null) {
  const listeners = new Set<(m: FrameMessage) => void>();
  const sent: unknown[] = [];
  const bridge: Bridge = {
    send(message) {
      sent.push(message);
      if (message.type === 'capture' && answer) {
        const reply = answer(message.requestId);
        queueMicrotask(() => {
          for (const l of listeners) l(reply);
        });
      }
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { bridge, sent };
}

const png =
  (width: number, height: number) =>
  (requestId: string): FrameMessage => ({
    ...env,
    type: 'captured',
    requestId,
    png: 'iVBORw==',
    width,
    height,
  });

const server: ServerStatus = {
  state: 'running',
  folder: '/work/shop',
  command: 'pnpm dev',
  upstream: 'http://localhost:3000',
  proxy: 'http://127.0.0.1:5555',
  terminal: 3,
  log: [],
  error: null,
  exitCode: null,
};

const request = (over: Partial<CaptureRequest> = {}): CaptureRequest => ({
  requestId: 'r1',
  root: '/work/shop',
  frameId: 'b',
  path: 'button.pay',
  ratio: 2,
  frame: { url: '/variants/b', width: 390, height: 844 },
  server,
  ...over,
});

/** Deps with no live frame and an offscreen frame that is ready with `bridge` (or never, for null). */
function deps(bridge: Bridge | null, live: Bridge | null = null, loading: Promise<Bridge | null> | null = null) {
  const mounted: OffscreenSpec[] = [];
  const dispose = vi.fn();
  const d: CaptureHostDeps = {
    live: vi.fn(() => live),
    loading: vi.fn(() => loading),
    mount: (spec) => {
      mounted.push(spec);
      return { ready: bridge ? Promise.resolve(bridge) : new Promise<Bridge>(() => {}), dispose };
    },
  };
  return { d, mounted, dispose };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('serveCapture', () => {
  test('a frame live on the canvas is captured there, the size in CSS pixels', async () => {
    const page = fakeBridge(png(700, 100));
    const { d, mounted } = deps(null, page.bridge);
    await expect(serveCapture(request(), d)).resolves.toEqual({ png: 'iVBORw==', width: 350, height: 50 });
    expect(d.live).toHaveBeenCalledWith('/work/shop', 'b');
    expect(page.sent[0]).toMatchObject({ type: 'capture', target: { kind: 'element', path: 'button.pay' }, ratio: 2 });
    expect(mounted).toEqual([]);
  });

  test('a frame still loading on the canvas (just added, or reloading) is waited for, not loaded twice', async () => {
    const page = fakeBridge(png(700, 100));
    let ready!: (b: Bridge | null) => void;
    const { d, mounted } = deps(null, null, new Promise((r) => (ready = r)));
    const outcome = serveCapture(request(), d);
    ready(page.bridge);
    await expect(outcome).resolves.toEqual({ png: 'iVBORw==', width: 350, height: 50 });
    expect(d.loading).toHaveBeenCalledWith('/work/shop', 'b', expect.any(AbortSignal));
    expect(mounted).toEqual([]);
  });

  test('a page that reloads while it is captured is asked again once the new page says ready', async () => {
    let asked = 0;
    const page = fakeBridge((requestId) => {
      asked += 1;
      return asked === 1 ? { ...env, type: 'ready', url: '/', title: '', react: false } : png(700, 100)(requestId);
    });
    const { d, mounted } = deps(null, page.bridge);
    await expect(serveCapture(request(), d)).resolves.toEqual({ png: 'iVBORw==', width: 350, height: 50 });
    expect(asked).toBe(2);
    expect(mounted).toEqual([]);
  });

  test('an offscreen page that says ready again (a React app once mounted) is asked again', async () => {
    let asked = 0;
    const page = fakeBridge((requestId) => {
      asked += 1;
      return asked === 1 ? { ...env, type: 'ready', url: '/', title: '', react: true } : png(700, 100)(requestId);
    });
    const { d } = deps(page.bridge);
    await expect(serveCapture(request(), d)).resolves.toMatchObject({ width: 350 });
    expect(asked).toBe(2);
  });

  test('a loading frame that goes from the canvas is loaded offscreen instead', async () => {
    const page = fakeBridge(png(700, 100));
    const { d, mounted } = deps(page.bridge, null, Promise.resolve(null));
    await expect(serveCapture(request(), d)).resolves.toMatchObject({ width: 350 });
    expect(mounted).toHaveLength(1);
  });

  test('a loading frame that never says ready gives up after 10 s', async () => {
    vi.useFakeTimers();
    const { d } = deps(null, null, new Promise(() => {}));
    const outcome = serveCapture(request(), d);
    await vi.advanceTimersByTimeAsync(10_500);
    await expect(outcome).resolves.toEqual({ error: 'The frame didn’t load in 10 s.' });
  });

  test('a whole frame is asked without a path and measures as the frame', async () => {
    const page = fakeBridge(png(780, 1688));
    const { d } = deps(null, page.bridge);
    await expect(serveCapture(request({ path: null }), d)).resolves.toEqual({
      png: 'iVBORw==',
      width: 390,
      height: 844,
    });
    expect(page.sent[0]).toMatchObject({ target: { kind: 'frame' } });
  });

  test('a frame off the canvas loads offscreen at its size from the root’s server, then goes', async () => {
    const page = fakeBridge(png(700, 100));
    const { d, mounted, dispose } = deps(page.bridge);
    await expect(serveCapture(request(), d)).resolves.toMatchObject({ width: 350 });
    expect(mounted).toEqual([
      {
        frameId: 'b',
        src: 'http://127.0.0.1:5555/variants/b',
        origin: 'http://127.0.0.1:5555',
        url: '/variants/b',
        width: 390,
        height: 844,
        installed: false,
      },
    ]);
    expect(dispose).toHaveBeenCalledOnce();
  });

  test('an unknown frame, or one of another folder’s server, is refused with a reason', async () => {
    const { d, mounted } = deps(fakeBridge(png(1, 1)).bridge);
    await expect(serveCapture(request({ frame: null }), d)).resolves.toEqual({
      error: 'There is no frame "b" on that canvas.',
    });
    await expect(serveCapture(request({ server: { ...server, folder: '/work/other' } }), d)).resolves.toEqual({
      error: "The dev server isn't running: call design_server_start.",
    });
    await expect(serveCapture(request({ server: { ...server, state: 'exited' } }), d)).resolves.toEqual({
      error: "The dev server isn't running: call design_server_start.",
    });
    expect(mounted).toEqual([]);
  });

  test('a page that never says it is ready gives up after 10 s and goes', async () => {
    vi.useFakeTimers();
    const { d, dispose } = deps(null);
    const outcome = serveCapture(request(), d);
    await vi.advanceTimersByTimeAsync(10_500);
    await expect(outcome).resolves.toEqual({ error: 'The frame didn’t load in 10 s.' });
    expect(dispose).toHaveBeenCalledOnce();
  });

  test('the frame agent’s reason comes back as the error', async () => {
    const page = fakeBridge((requestId) => ({
      ...env,
      type: 'captureFailed',
      requestId,
      reason: 'The element is hidden.',
    }));
    const { d, dispose } = deps(page.bridge);
    await expect(serveCapture(request(), d)).resolves.toEqual({ error: 'The element is hidden.' });
    expect(dispose).toHaveBeenCalledOnce();
  });

  test('a capture that never comes back times out', async () => {
    vi.useFakeTimers();
    const page = fakeBridge(null);
    const { d } = deps(null, page.bridge);
    const outcome = serveCapture(request(), d, { captureMs: 1000 });
    await vi.advanceTimersByTimeAsync(1500);
    await expect(outcome).resolves.toEqual({ error: 'The frame didn’t answer in 1 s.' });
  });
});

describe('oneAtATime', () => {
  test('captures run one after another, whoever asks, and a failure does not stop the next', async () => {
    const run = oneAtATime();
    const log: string[] = [];
    const job =
      (name: string, fail = false) =>
      async () => {
        log.push(`${name} start`);
        await new Promise((resolve) => setTimeout(resolve, 1));
        log.push(`${name} end`);
        if (fail) throw new Error(name);
        return name;
      };
    const agent = run(job('agent', true));
    const user = run(job('user'));
    await expect(agent).rejects.toThrow('agent');
    await expect(user).resolves.toBe('user');
    expect(log).toEqual(['agent start', 'agent end', 'user start', 'user end']);
  });
});
