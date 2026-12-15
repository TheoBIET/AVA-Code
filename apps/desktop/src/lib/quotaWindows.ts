import type { QuotaWindow } from './api';

/** How long a limit window lasts, in minutes, read from the label the backend writes; null when it does not say. */
export function windowMinutes(label: string): number | null {
  const text = label.toLowerCase();
  if (text.startsWith('weekly') || text.startsWith('seven day')) return 7 * 1440;
  if (text.startsWith('five hour')) return 300;
  if (text.startsWith('daily')) return 1440;
  if (text.startsWith('monthly')) return 30 * 1440;
  const match = /^(\d+)[\s-]*(minute|hour|day)/.exec(text);
  if (!match) return null;
  let unit = 1;
  if (match[2] === 'hour') unit = 60;
  if (match[2] === 'day') unit = 1440;
  // Codex writes "0 minutes" when it does not say how long the window lasts.
  const minutes = Number(match[1]) * unit;
  return minutes > 0 ? minutes : null;
}

/**
 * The windows from the shortest to the longest, the one that bites first leading; windows of the same or an unknown
 * length (Cursor's three share the billing cycle) keep the order the agent reported them in.
 */
export function shortestFirst(windows: QuotaWindow[]): QuotaWindow[] {
  return windows
    .map((w, i) => ({ w, i, minutes: windowMinutes(w.label) ?? Infinity }))
    .sort((a, b) => a.minutes - b.minutes || a.i - b.i)
    .map(({ w }) => w);
}

/** The window closest to its limit; null when there is none. */
export function tightest(windows: QuotaWindow[]): QuotaWindow | null {
  return windows.reduce<QuotaWindow | null>((m, w) => (m && m.usedPercent >= w.usedPercent ? m : w), null);
}

/** A limit's tone: calm below 80%, amber from 80%, coral from 90%. */
export function heat(percent: number | null): 'calm' | 'warm' | 'hot' {
  if (percent === null || percent < 80) return 'calm';
  return percent < 90 ? 'warm' : 'hot';
}

/** How a quota ring is drawn: each window's radius, from the outside in, the stroke, and whether the logo fits. */
export type RingGeometry = { stroke: number; radii: number[]; logo: boolean };

/**
 * Concentric rings in a square of `size` pixels, one per window: one ring as thick as ever; two thinner ones still
 * leave room for the provider's logo; from three, thinner again around a hole for the tightest window's figure.
 */
export function ringGeometry(count: number, size: number): RingGeometry {
  const rings = Math.max(1, count);
  let stroke = 2.5;
  let gap = 0;
  if (rings === 2) {
    stroke = 2;
    gap = 1;
  } else if (rings > 2) {
    // Rings and gaps share at most 8 px of the radius, so the figure keeps a hole of about 12 px.
    const step = Math.min(2.5, 8 / rings);
    stroke = step * 0.7;
    gap = step - stroke;
  }
  const outer = size / 2 - stroke / 2;
  return { stroke, radii: Array.from({ length: rings }, (_, i) => outer - i * (stroke + gap)), logo: rings <= 2 };
}
