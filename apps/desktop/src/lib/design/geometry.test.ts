import { describe, expect, it, test } from 'vitest';

import {
  align,
  distribute,
  MAX_ZOOM,
  MIN_ZOOM,
  distances,
  fitCamera,
  intersects,
  marqueeHits,
  rectFromPoints,
  reorderIndex,
  resizeRect,
  screenToWorld,
  snap,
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

  it('reorderIndex finds the slot between the 2nd and 3rd child of a column', () => {
    const column = [
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 0, y: 50, width: 100, height: 40 },
      { x: 0, y: 100, width: 100, height: 40 },
    ];
    expect(reorderIndex(column, 'column', { x: 50, y: 95 })).toBe(2);
    expect(reorderIndex(column, 'column', { x: 50, y: -10 })).toBe(0);
    expect(reorderIndex(column, 'column', { x: 50, y: 15 })).toBe(0);
    expect(reorderIndex(column, 'column', { x: 50, y: 25 })).toBe(1);
    expect(reorderIndex(column, 'column', { x: 50, y: 500 })).toBe(3);
    expect(reorderIndex([], 'column', { x: 0, y: 0 })).toBe(0);
  });

  it('reorderIndex reads a row along x', () => {
    const row = [
      { x: 0, y: 0, width: 40, height: 40 },
      { x: 50, y: 0, width: 40, height: 40 },
    ];
    expect(reorderIndex(row, 'row', { x: 30, y: 999 })).toBe(1);
    expect(reorderIndex(row, 'row', { x: 80, y: 0 })).toBe(2);
  });

  it('snap aligns left edges within the threshold and draws the guide', () => {
    const moving = { x: 103, y: 200, width: 50, height: 20 };
    const other = { x: 100, y: 0, width: 80, height: 40 };
    const out = snap(moving, [other], 6);
    expect(out.dx).toBe(-3);
    expect(out.dy).toBe(0);
    expect(out.guides).toContainEqual({ axis: 'x', at: 100, from: 0, to: 220 });
    expect(out.guides.every((g) => g.axis === 'x')).toBe(true);
  });

  it('snap leaves a rect alone beyond the threshold', () => {
    const out = snap({ x: 110, y: 300, width: 50, height: 20 }, [{ x: 100, y: 0, width: 200, height: 40 }], 6);
    expect(out).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it('snap takes the nearest line, centres included', () => {
    // The moving centre (x 127) is 2 from the other's centre (125); its right edge is 4 from the other's right.
    const out = snap({ x: 108, y: 0, width: 38, height: 10 }, [{ x: 100, y: 100, width: 50, height: 10 }], 6);
    expect(out.dx).toBe(-2);
    expect(out.guides).toContainEqual({ axis: 'x', at: 125, from: 0, to: 110 });
  });

  it('resizeRect moves the dragged edges only', () => {
    const r = { x: 0, y: 0, width: 100, height: 50 };
    expect(resizeRect(r, { x: 1, y: 1 }, { x: 150, y: 80 }, false)).toEqual({ x: 0, y: 0, width: 150, height: 80 });
    expect(resizeRect(r, { x: 0, y: 0.5 }, { x: 20, y: 999 }, false)).toEqual({ x: 20, y: 0, width: 80, height: 50 });
    expect(resizeRect(r, { x: 0.5, y: 0 }, { x: 999, y: -10 }, false)).toEqual({
      x: 0,
      y: -10,
      width: 100,
      height: 60,
    });
  });

  it('resizeRect flips past the opposite edge', () => {
    const r = { x: 0, y: 0, width: 100, height: 50 };
    expect(resizeRect(r, { x: 1, y: 1 }, { x: -50, y: -20 }, false)).toEqual({ x: -50, y: -20, width: 50, height: 20 });
  });

  it('resizeRect keeps the ratio from the larger change', () => {
    const r = { x: 0, y: 0, width: 100, height: 50 };
    expect(resizeRect(r, { x: 1, y: 1 }, { x: 200, y: 60 }, true)).toEqual({ x: 0, y: 0, width: 200, height: 100 });
    // From the top left corner, the bottom right stays put.
    expect(resizeRect(r, { x: 0, y: 0 }, { x: 50, y: 0 }, true)).toEqual({ x: 50, y: 25, width: 50, height: 25 });
    // An edge handle scales the other axis around the centre.
    expect(resizeRect(r, { x: 0.5, y: 1 }, { x: 0, y: 100 }, true)).toEqual({ x: -50, y: 0, width: 200, height: 100 });
  });

  it('distances measure to the nearest neighbour on each side, else to the container', () => {
    const moving = { x: 100, y: 100, width: 50, height: 50 };
    const left = { x: 20, y: 110, width: 30, height: 10 };
    const container = { x: 0, y: 0, width: 400, height: 300 };
    const out = distances(moving, [left], container);
    expect(out).toContainEqual({ axis: 'x', from: 50, to: 100, at: 115 });
    expect(out).toContainEqual({ axis: 'x', from: 150, to: 400, at: 125 });
    expect(out).toContainEqual({ axis: 'y', from: 0, to: 100, at: 125 });
    expect(out).toContainEqual({ axis: 'y', from: 150, to: 300, at: 125 });
    expect(out).toHaveLength(4);
  });
});

describe('align and distribute', () => {
  const rects = [
    { id: 'a', rect: { x: 0, y: 0, width: 100, height: 50 } },
    { id: 'b', rect: { x: 300, y: 40, width: 50, height: 100 } },
    { id: 'c', rect: { x: 120, y: 200, width: 80, height: 20 } },
  ];

  test('align and distribute', () => {
    expect(align(rects, 'left')).toEqual({ a: { x: 0, y: 0 }, b: { x: 0, y: 40 }, c: { x: 0, y: 200 } });
    expect(align(rects, 'right')).toEqual({ a: { x: 250, y: 0 }, b: { x: 300, y: 40 }, c: { x: 270, y: 200 } });
    expect(align(rects, 'hcenter')).toEqual({ a: { x: 125, y: 0 }, b: { x: 150, y: 40 }, c: { x: 135, y: 200 } });
    expect(align(rects, 'top')).toEqual({ a: { x: 0, y: 0 }, b: { x: 300, y: 0 }, c: { x: 120, y: 0 } });
    expect(align(rects, 'vcenter')).toEqual({ a: { x: 0, y: 85 }, b: { x: 300, y: 60 }, c: { x: 120, y: 100 } });
    expect(align(rects, 'bottom')).toEqual({ a: { x: 0, y: 170 }, b: { x: 300, y: 120 }, c: { x: 120, y: 200 } });

    // Spans 0..350 with 230 of widths: 60 between each; the first and the last stay.
    expect(distribute(rects, 'x')).toEqual({ a: { x: 0, y: 0 }, c: { x: 160, y: 200 }, b: { x: 300, y: 40 } });
    // Spans 0..220 with 170 of heights: 25 between each.
    expect(distribute(rects, 'y')).toEqual({ a: { x: 0, y: 0 }, b: { x: 300, y: 75 }, c: { x: 120, y: 200 } });
  });

  test('two items or fewer do not move', () => {
    const two = rects.slice(0, 2);
    expect(distribute(two, 'x')).toEqual({ a: { x: 0, y: 0 }, b: { x: 300, y: 40 } });
    expect(align([], 'left')).toEqual({});
  });
});
