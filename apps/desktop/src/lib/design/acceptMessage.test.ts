import { describe, expect, test } from 'vitest';

import { acceptsFrameMessage } from './acceptMessage';
import { frameName, PROTOCOL } from './protocol';

const win = {};
const el = { contentWindow: win, name: frameName('f1') };
const ready = { protocol: PROTOCOL, frameId: 'f1', type: 'ready', url: '/', title: 'T', react: false };
const event = (over: Partial<{ origin: string; source: unknown; data: unknown }> = {}) => ({
  origin: 'http://127.0.0.1:4100',
  source: win,
  data: ready,
  ...over,
});

describe('acceptsFrameMessage', () => {
  test('takes a parsed message of this frame, from its window and origin', () => {
    expect(acceptsFrameMessage(event(), el, 'http://127.0.0.1:4100', 'f1')?.type).toBe('ready');
  });

  test('refuses another origin, another window, a renamed iframe and another frame’s or a bad message', () => {
    expect(
      acceptsFrameMessage(event({ origin: 'https://evil.example' }), el, 'http://127.0.0.1:4100', 'f1'),
    ).toBeNull();
    expect(acceptsFrameMessage(event({ source: {} }), el, 'http://127.0.0.1:4100', 'f1')).toBeNull();
    expect(acceptsFrameMessage(event(), { ...el, name: frameName('f2') }, 'http://127.0.0.1:4100', 'f1')).toBeNull();
    expect(
      acceptsFrameMessage(event({ data: { ...ready, frameId: 'f2' } }), el, 'http://127.0.0.1:4100', 'f1'),
    ).toBeNull();
    expect(acceptsFrameMessage(event({ data: { type: 'ready' } }), el, 'http://127.0.0.1:4100', 'f1')).toBeNull();
    expect(acceptsFrameMessage(event(), el, null, 'f1')).toBeNull();
    expect(
      acceptsFrameMessage(event({ source: null }), { ...el, contentWindow: null }, 'http://127.0.0.1:4100', 'f1'),
    ).toBeNull();
  });
});
