import { describe, expect, it } from 'vitest';

import { ownWidth, shownColumns, shownSizes, shownWidth, unitOf, widthShare } from './pageGrid';

describe('a page’s grid', () => {
  it('shows a coarse grid’s columns while they fit, fewer when narrow', () => {
    expect(shownColumns(6, 1100, 12)).toBe(6);
    expect(shownColumns(6, 700, 12)).toBe(4);
    expect(shownColumns(4, 1100, 12)).toBe(4);
  });

  it('shows a fine grid whole while six coarse columns fit, else scaled to columns it divides into', () => {
    expect(shownColumns(12, 1100, 12)).toBe(12);
    expect(shownColumns(24, 1100, 12)).toBe(24);
    // Five fit: four, which 12 and 24 divide into.
    expect(shownColumns(12, 880, 12)).toBe(4);
    expect(shownColumns(24, 880, 12)).toBe(4);
    expect(shownColumns(12, 300, 12)).toBe(1);
  });

  it('scales a fine grid’s blocks, and a size picked back to its own columns', () => {
    // Four equal stats of 3 on 12 stay equal on 4 columns; a half stays a half.
    expect([3, 3, 3, 3].map((w) => shownWidth(w, 12, 4))).toEqual([1, 1, 1, 1]);
    expect(shownWidth(6, 12, 4)).toBe(2);
    expect(shownWidth(12, 12, 12)).toBe(12);
    expect(shownWidth(5, 6, 4)).toBe(4);
    expect(ownWidth(2, 12, 4)).toBe(6);
    expect(ownWidth(3, 12, 12)).toBe(3);
  });

  it('offers a widget’s sizes in a fine grid’s columns', () => {
    expect(unitOf(6)).toBe(1);
    expect(unitOf(12)).toBe(2);
    expect(unitOf(24)).toBe(4);
    const sizes = shownSizes('metricStat', 12, 12);
    expect(sizes.every((s) => s.w % 2 === 0 && s.w <= 12)).toBe(true);
    expect(shownSizes('metricStat', 12, 4)).toEqual(shownSizes('metricStat', 4, 4));
    expect(widthShare(3, 12)).toBe(0.25);
  });
});
