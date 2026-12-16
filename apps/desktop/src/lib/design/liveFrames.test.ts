import { describe, expect, test } from 'vitest';

import { pickLive } from './liveFrames';
import type { Frame } from './types';

const frame = (id: string, x: number, y: number, over: Partial<Frame> = {}): Frame => ({
  id,
  name: id,
  url: '/',
  x,
  y,
  width: 400,
  height: 300,
  z: 0,
  ...over,
});

// A 4 × 3 grid of frames 500 apart, the viewport 1000 × 800 at zoom 0.5 showing world 0..2000 × 0..1600.
const grid = Array.from({ length: 12 }, (_, i) => frame(`f${i}`, (i % 4) * 500, Math.floor(i / 4) * 500));
const camera = { x: 0, y: 0, zoom: 0.5 };
const viewport = { width: 1000, height: 800 };

describe('pickLive', () => {
  test('pickLive keeps six frames nearest the centre and the selected one', () => {
    const live = pickLive(grid, camera, viewport, { keep: ['f0'] });
    expect(live.size).toBe(6);
    expect(live.has('f0')).toBe(true);
    // The centre (1000, 800) is nearest f5 and f6.
    expect(live.has('f5')).toBe(true);
    expect(live.has('f6')).toBe(true);
  });

  test('frames far outside the viewport stay thumbnails', () => {
    const far = [...grid, frame('far', 9000, 9000)];
    expect(pickLive(far, camera, viewport, { max: 20 }).has('far')).toBe(false);
    // The margin grows the viewport by a quarter on each side.
    const near = [frame('near', 2300, 0)];
    expect(pickLive(near, camera, viewport).has('near')).toBe(true);
    expect(pickLive(near, camera, viewport, { margin: 0 }).has('near')).toBe(false);
  });

  test('zoomed far out, frames are still live, six at most', () => {
    expect(pickLive(grid, { x: 0, y: 0, zoom: 0.05 }, viewport).size).toBe(6);
  });

  test('hidden frames never are', () => {
    const hidden = [frame('h', 0, 0, { hidden: true })];
    expect(pickLive(hidden, camera, viewport).size).toBe(0);
  });
});
