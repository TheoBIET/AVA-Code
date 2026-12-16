import type { ProfileBlockKind } from './api';
import { sizesOf } from './profile';

/**
 * A grid of blocks as shown. Surfaces lay out on up to six columns of at least `MIN_COLUMN` px, fewer when narrow.
 * A page may ask for a finer grid, 12 or 24 columns (a Grafana dashboard's panels, so equal panels keep equal widths
 * and a row of them fills a row): it shows whole while six coarse columns fit, and below that its blocks scale down
 * to the coarse columns that do. Blocks keep their widths in the page's own columns; these give what is drawn.
 */
export const COARSE = 6;
export const MIN_COLUMN = 172;

/** The columns shown for a grid that wants `wanted` in a box `width` px wide with `gap` between columns. */
export function shownColumns(wanted: number, width: number, gap: number): number {
  const fit = Math.max(1, Math.floor((width + gap) / MIN_COLUMN));
  if (wanted <= COARSE) return Math.min(wanted, fit);
  if (fit >= COARSE) return wanted;
  // Scaled down to a number of columns the fine grid divides into, so its rows still come out even (4 of 12, not 5).
  let shown = fit;
  while (shown > 1 && wanted % shown !== 0) shown -= 1;
  return shown;
}

/** Whether a fine grid shows scaled down: fewer columns than its own. */
const scaled = (wanted: number, shown: number) => wanted > COARSE && shown < wanted;

/** A block's width as shown: its own, or scaled down from a fine grid's, at most the columns shown. */
export function shownWidth(w: number, wanted: number, shown: number): number {
  if (!scaled(wanted, shown)) return Math.max(1, Math.min(w, shown));
  return Math.max(1, Math.min(shown, Math.round((w * shown) / wanted)));
}

/** A width picked on the grid as shown, in the grid's own columns. */
export function ownWidth(w: number, wanted: number, shown: number): number {
  if (!scaled(wanted, shown)) return w;
  return Math.max(1, Math.min(wanted, Math.round((w * wanted) / shown)));
}

/** How many of a grid's own columns stand for one of the coarse grid's: 2 on 12, 4 on 24, else 1. */
export const unitOf = (columns: number) => (columns > COARSE ? Math.round(columns / COARSE) : 1);

/** The sizes a block can take on the grid as shown: its widget's, in columns as shown. */
export function shownSizes(kind: ProfileBlockKind, wanted: number, shown: number): { w: number; h: number }[] {
  if (scaled(wanted, shown) || wanted <= COARSE) return sizesOf(kind, shown);
  const unit = unitOf(wanted);
  const seen = new Set<string>();
  return sizesOf(kind, COARSE)
    .map((s) => ({ w: Math.min(s.w * unit, wanted), h: s.h }))
    .filter((s) => {
      const key = `${s.w}x${s.h}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** A block's share of the page's width, from 0 to 1: what its chart's points follow. */
export const widthShare = (w: number, columns: number) => Math.min(1, w / Math.max(1, columns));
