import { describe, expect, it } from 'vitest';

import type { QuotaWindow } from './api';
import { heat, ringGeometry, shortestFirst, tightest, windowMinutes } from './quotaWindows';

const w = (label: string, usedPercent = 0): QuotaWindow => ({ label, usedPercent, resetsAt: null });

describe('windowMinutes', () => {
  it('reads the labels the backend writes', () => {
    expect(windowMinutes('5-hour')).toBe(300);
    expect(windowMinutes('Weekly')).toBe(10080);
    expect(windowMinutes('Weekly, Opus')).toBe(10080);
    expect(windowMinutes('Monthly')).toBe(43200);
    expect(windowMinutes('3 days')).toBe(4320);
    expect(windowMinutes('2 hours')).toBe(120);
    expect(windowMinutes('90 minutes')).toBe(90);
    expect(windowMinutes('Seven day oauth apps')).toBe(10080);
    expect(windowMinutes('Cursor Models')).toBeNull();
    expect(windowMinutes('0 minutes')).toBeNull();
  });
});

describe('shortestFirst', () => {
  it('puts the shortest window first', () => {
    expect(shortestFirst([w('Weekly'), w('5-hour')]).map((x) => x.label)).toEqual(['5-hour', 'Weekly']);
  });
  it('keeps the reported order for windows of unknown length', () => {
    const cursor = [w('Cursor Models'), w('Other Models'), w('Plan')];
    expect(shortestFirst(cursor).map((x) => x.label)).toEqual(['Cursor Models', 'Other Models', 'Plan']);
  });
  it('keeps windows of the same length in order', () => {
    const claude = [w('Weekly, Opus'), w('Weekly'), w('5-hour')];
    expect(shortestFirst(claude).map((x) => x.label)).toEqual(['5-hour', 'Weekly, Opus', 'Weekly']);
  });
});

describe('tightest and heat', () => {
  it('finds the window closest to its limit', () => {
    expect(tightest([w('5-hour', 64), w('Weekly', 81)])?.label).toBe('Weekly');
    expect(tightest([])).toBeNull();
  });
  it('turns amber at 80% and coral at 90%', () => {
    expect([heat(null), heat(79), heat(80), heat(90)]).toEqual(['calm', 'calm', 'warm', 'hot']);
  });
});

describe('ringGeometry', () => {
  it('draws one ring as before', () => {
    expect(ringGeometry(1, 28)).toEqual({ stroke: 2.5, radii: [12.75], logo: true });
    expect(ringGeometry(0, 28).radii).toHaveLength(1);
  });
  it('keeps the logo with two rings', () => {
    const g = ringGeometry(2, 28);
    expect(g.logo).toBe(true);
    expect(g.radii).toEqual([13, 10]);
  });
  it('gives the middle to the figure from three rings, every ring inside the square', () => {
    for (const count of [3, 4, 6]) {
      const g = ringGeometry(count, 28);
      expect(g.logo).toBe(false);
      expect(g.radii).toHaveLength(count);
      const hole = (Math.min(...g.radii) - g.stroke / 2) * 2;
      expect(hole).toBeGreaterThanOrEqual(12);
      expect(Math.max(...g.radii) + g.stroke / 2).toBeLessThanOrEqual(14);
    }
  });
});
