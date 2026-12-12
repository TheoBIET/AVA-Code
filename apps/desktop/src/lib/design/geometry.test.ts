import { describe, expect, it } from 'vitest';

import {
  MAX_ZOOM,
  MIN_ZOOM,
  fitCamera,
  intersects,
  marqueeHits,
  rectFromPoints,
  screenToWorld,
  unionRect,
  wheelZoomFactor,
  worldToScreen,
  zoomAt,
} from './geometry';

describe('geometry', () => {
  it('screenToWorld undoes worldToScreen', () => {
    const camera = { x: 120, y: -40, zoom: 0.37 };
    const p = { x: 512.5, y: -33 };
    const back = screenToWorld(worldToScreen(p, camera), camera);
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.y).toBeCloseTo(p.y, 9);
  });

  it('worldToScreen scales then translates', () => {
    expect(worldToScreen({ x: 10, y: 20 }, { x: 5, y: 7, zoom: 2 })).toEqual({ x: 25, y: 47 });
  });

  it('zoomAt keeps the point under the pointer', () => {
    const camera = { x: 30, y: 60, zoom: 1.5 };
    const pointer = { x: 400, y: 250 };
    const before = screenToWorld(pointer, camera);
    const next = zoomAt(camera, pointer, 2.5);
    expect(next.zoom).toBeCloseTo(3.75, 9);
    const after = screenToWorld(pointer, next);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it('zoom clamps between 5% and 800%', () => {
    const camera = { x: 0, y: 0, zoom: 1 };
    expect(zoomAt(camera, { x: 0, y: 0 }, 100).zoom).toBe(MAX_ZOOM);
    expect(zoomAt(camera, { x: 0, y: 0 }, 0.0001).zoom).toBe(MIN_ZOOM);
    expect(MIN_ZOOM).toBe(0.05);
    expect(MAX_ZOOM).toBe(8);
  });

  it('a clamped zoom still keeps the point under the pointer', () => {
    const camera = { x: 10, y: 10, zoom: 6 };
    const pointer = { x: 300, y: 200 };
    const before = screenToWorld(pointer, camera);
    const after = screenToWorld(pointer, zoomAt(camera, pointer, 10));
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it('fitCamera centres two screens', () => {
    // Two 390×844 screens 100 apart: 880 wide in all.
    const bounds = unionRect([
      { x: 0, y: 0, width: 390, height: 844 },
      { x: 490, y: 0, width: 390, height: 844 },
    ]);
    expect(bounds).toEqual({ x: 0, y: 0, width: 880, height: 844 });
    const viewport = { width: 1200, height: 800 };
    const camera = fitCamera(bounds ?? { x: 0, y: 0, width: 0, height: 0 }, viewport);
    // The height decides: (800 - 160) / 844.
    expect(camera.zoom).toBeCloseTo(640 / 844, 9);
    const topLeft = worldToScreen({ x: 0, y: 0 }, camera);
    const bottomRight = worldToScreen({ x: 880, y: 844 }, camera);
    expect((topLeft.x + bottomRight.x) / 2).toBeCloseTo(600, 9);
    expect((topLeft.y + bottomRight.y) / 2).toBeCloseTo(400, 9);
    expect(topLeft.y).toBeCloseTo(80, 9);
  });

  it('fitCamera honours its padding and a ceiling', () => {
    const camera = fitCamera({ x: 100, y: 100, width: 10, height: 10 }, { width: 400, height: 400 }, 0, 1);
    expect(camera.zoom).toBe(1);
    const centre = worldToScreen({ x: 105, y: 105 }, camera);
    expect(centre).toEqual({ x: 200, y: 200 });
  });

  it('fitCamera survives an empty box and a tiny viewport', () => {
    const camera = fitCamera({ x: 0, y: 0, width: 0, height: 0 }, { width: 50, height: 50 });
    expect(Number.isFinite(camera.x)).toBe(true);
    expect(Number.isFinite(camera.zoom)).toBe(true);
    expect(camera.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
    expect(camera.zoom).toBeLessThanOrEqual(MAX_ZOOM);
  });

  it('unionRect of nothing is null', () => {
    expect(unionRect([])).toBeNull();
  });

  it('rectFromPoints works whichever way the drag goes', () => {
    expect(rectFromPoints({ x: 50, y: 10 }, { x: 20, y: 40 })).toEqual({ x: 20, y: 10, width: 30, height: 30 });
  });

  it('intersects counts touching edges as no overlap', () => {
    const a = { x: 0, y: 0, width: 10, height: 10 };
    expect(intersects(a, { x: 5, y: 5, width: 10, height: 10 })).toBe(true);
    expect(intersects(a, { x: 10, y: 0, width: 10, height: 10 })).toBe(false);
    expect(intersects(a, { x: 2, y: 2, width: 2, height: 2 })).toBe(true);
  });

  it('marqueeHits returns the rects a box intersects, in order', () => {
    const rects = [
      { id: 'a', rect: { x: 0, y: 0, width: 100, height: 100 } },
      { id: 'b', rect: { x: 200, y: 0, width: 100, height: 100 } },
      { id: 'c', rect: { x: 400, y: 0, width: 100, height: 100 } },
    ];
    expect(marqueeHits({ x: 50, y: 50, width: 200, height: 10 }, rects)).toEqual(['a', 'b']);
    expect(marqueeHits({ x: 120, y: 0, width: 40, height: 40 }, rects)).toEqual([]);
    expect(marqueeHits({ x: -10, y: -10, width: 600, height: 200 }, rects)).toEqual(['a', 'b', 'c']);
  });

  it('wheelZoomFactor zooms in on a negative delta and stays bounded', () => {
    expect(wheelZoomFactor(-10, true)).toBeGreaterThan(1);
    expect(wheelZoomFactor(10, true)).toBeLessThan(1);
    expect(wheelZoomFactor(0, false)).toBe(1);
    // A mouse wheel's notch and a huge delta give the same, bounded step.
    expect(wheelZoomFactor(10_000, false)).toBe(wheelZoomFactor(100, false));
  });
});
