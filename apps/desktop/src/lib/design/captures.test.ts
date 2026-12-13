import { afterEach, describe, expect, test, vi } from 'vitest';

import { type Bridge, base64ToBytes, captureFrame, exportName, greetOnReady, PageLeft } from './captures';
import { type FrameMessage, PROTOCOL } from './protocol';
import type { Frame } from './types';

/** A bridge whose frame answers each capture with `answer` (or never, for null). */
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
  return { bridge, sent, listeners };
}

const env = { protocol: PROTOCOL, frameId: 'f1' } as const;

afterEach(() => {
  vi.useRealTimers();
});

describe('captureFrame', () => {
  test('captureFrame resolves with the png and rejects with the agent’s reason', async () => {
    const ok = fakeBridge((requestId) => ({
      ...env,
      type: 'captured',
      requestId,
      png: 'AAAA',
      width: 390,
      height: 844,
    }));
    await expect(captureFrame(ok.bridge, { kind: 'frame' }, 1)).resolves.toEqual({
      png: 'AAAA',
      width: 390,
      height: 844,
    });
    expect(ok.sent[0]).toMatchObject({ type: 'capture', target: { kind: 'frame' }, ratio: 1 });
    expect(ok.listeners.size).toBe(0);

    const failed = fakeBridge((requestId) => ({ ...env, type: 'captureFailed', requestId, reason: 'Hidden.' }));
    await expect(captureFrame(failed.bridge, { kind: 'element', path: 'p' }, 2)).rejects.toThrow('Hidden.');
  });

  test('captureFrame ignores other requests’ answers and gives up after the timeout', async () => {
    vi.useFakeTimers();
    const other = fakeBridge(() => ({
      ...env,
      type: 'captured',
      requestId: 'someone-else',
      png: 'B',
      width: 1,
      height: 1,
    }));
    const pending = captureFrame(other.bridge, { kind: 'frame' }, 1, 500);
    const check = expect(pending).rejects.toThrow(/^The frame didn’t answer in /);
    await vi.advanceTimersByTimeAsync(600);
    await check;
    expect(other.listeners.size).toBe(0);
  });
});

test('captureFrame gives up at once when a page says ready before answering (a reload: the request is lost)', async () => {
  const reloaded = fakeBridge(() => ({ ...env, type: 'ready', url: '/', title: '', react: false }));
  const pending = captureFrame(reloaded.bridge, { kind: 'frame' }, 1);
  await expect(pending).rejects.toBeInstanceOf(PageLeft);
  expect(reloaded.listeners.size).toBe(0);
});

test('base64ToBytes decodes a PNG’s base64', () => {
  expect([...base64ToBytes('iVBORw==')]).toEqual([0x89, 0x50, 0x4e, 0x47]);
});

describe('exportName', () => {
  const frame = (name: string): Frame => ({ id: 'f', name, url: '/', x: 0, y: 0, width: 390, height: 844, z: 0 });
  const facts = (component: string | null, tag = 'button') => ({ component, tag });

  test('exportName names the frame, the component and the scale', () => {
    expect(exportName(frame('B · Steps'), facts('PayButton'), 2)).toBe('B · Steps — PayButton@2x');
    expect(exportName(frame('B · Steps'), null, 1)).toBe('B · Steps');
    expect(exportName(frame('B · Steps'), null, 2)).toBe('B · Steps@2x');
  });

  test('an element without a component is named by its tag', () => {
    expect(exportName(frame('Checkout'), facts(null, 'section'), 1)).toBe('Checkout — section');
  });
});

describe('greetOnReady', () => {
  test('every ready (a first load, a reload, a navigation) is told the zoom, the mode and the tracked elements', () => {
    const listeners = new Set<(m: FrameMessage) => void>();
    const sent: unknown[] = [];
    const bridge: Bridge = {
      send: (m) => sent.push(m),
      on: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    };
    let anchors = [{ id: 'c1', path: 'button.pay' }];
    const off = greetOnReady(bridge, () => ({ zoom: 0.5, mode: 'select', anchors }));
    const ready: FrameMessage = { protocol: PROTOCOL, frameId: 'b', type: 'ready', url: '/', title: '', react: false };
    for (const l of listeners) l(ready);
    anchors = [...anchors, { id: 'c2', path: 'h1' }];
    for (const l of listeners) l({ protocol: PROTOCOL, frameId: 'b', type: 'scroll', x: 0, y: 1 });
    for (const l of listeners) l(ready);
    expect(sent).toEqual([
      { type: 'zoom', zoom: 0.5 },
      { type: 'mode', mode: 'select' },
      { type: 'track', anchors: [{ id: 'c1', path: 'button.pay' }] },
      { type: 'zoom', zoom: 0.5 },
      { type: 'mode', mode: 'select' },
      { type: 'track', anchors },
    ]);
    off();
    expect(listeners.size).toBe(0);
  });
});
