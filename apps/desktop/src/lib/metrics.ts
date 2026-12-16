import type { MetricColor, MetricReduce, MetricSeries, MetricThreshold } from './api';

/**
 * The monitoring blocks of a project's pages (`metrics.rs`, `grafana.rs`): how their values read (Grafana's units),
 * which colour a threshold gives, and how a stat sums a series up. Free of React.
 */

/** The windows a block offers; any duration written in its YAML works too. */
export const RANGES = ['15m', '1h', '6h', '24h', '7d', '30d'] as const;
export const DEFAULT_RANGE = '6h';
/** How often a block may read again; never when off. */
export const REFRESHES = ['off', '10s', '30s', '1m', '5m', '15m'] as const;

/** The units the settings list, Grafana's ids; an imported block may carry any other. */
export const UNITS: { id: string; label: string }[] = [
  { id: '', label: 'Number' },
  { id: 'percent', label: 'Percent (0–100)' },
  { id: 'percentunit', label: 'Percent (0–1)' },
  { id: 's', label: 'Seconds' },
  { id: 'ms', label: 'Milliseconds' },
  { id: 'bytes', label: 'Bytes (IEC)' },
  { id: 'decbytes', label: 'Bytes (SI)' },
  { id: 'Bps', label: 'Bytes / s' },
  { id: 'bps', label: 'Bits / s' },
  { id: 'reqps', label: 'Requests / s' },
  { id: 'ops', label: 'Operations / s' },
];

export const REDUCERS: { id: MetricReduce; label: string }[] = [
  { id: 'last', label: 'Last' },
  { id: 'mean', label: 'Mean' },
  { id: 'max', label: 'Max' },
  { id: 'min', label: 'Min' },
  { id: 'sum', label: 'Sum' },
  { id: 'first', label: 'First' },
];

/** A threshold's colour as the theme draws it. */
export const COLOR_VAR: Record<MetricColor, string> = {
  green: 'var(--color-success)',
  yellow: 'var(--color-warning)',
  orange: 'var(--color-series-2)',
  red: 'var(--color-danger)',
  blue: 'var(--color-accent)',
  purple: 'var(--color-series-5)',
  gray: 'var(--color-muted)',
};
export const COLORS: MetricColor[] = ['green', 'yellow', 'orange', 'red', 'blue', 'purple', 'gray'];

/** A duration in seconds (`30s`, `5m`, `6h`, `7d`, `1h30m`); null when it is not one. */
export function parseDuration(text: string): number | null {
  const parts = [...text.trim().matchAll(/(\d+)(ms|s|m|h|d|w|y)/g)];
  if (parts.length === 0 || parts.map((p) => p[0]).join('') !== text.trim()) return null;
  const size: Record<string, number> = { ms: 0, s: 1, m: 60, h: 3600, d: 86_400, w: 604_800, y: 31_536_000 };
  return parts.reduce((n, p) => n + Number(p[1]) * (size[p[2] ?? 's'] ?? 0), 0);
}

/** How a window reads: `Last 6 hours`. */
export function rangeLabel(range: string): string {
  const secs = parseDuration(range);
  if (secs === null) return range;
  const units: [number, string][] = [
    [86_400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ];
  for (const [size, word] of units) {
    if (secs >= size && secs % size === 0) {
      const n = secs / size;
      return n === 1 ? `Last ${word}` : `Last ${n} ${word}s`;
    }
  }
  return `Last ${range}`;
}

/** A number with about three significant digits, or the decimals asked for; trailing zeros dropped. */
function round(value: number, decimals: number | null | undefined): string {
  if (decimals !== null && decimals !== undefined) return value.toFixed(decimals);
  const abs = Math.abs(value);
  // About three significant digits: none past 100, one past 10, two past 1, three below.
  let places = 3;
  if (abs >= 100 || abs === 0) places = 0;
  else if (abs >= 10) places = 1;
  else if (abs >= 1) places = 2;
  return String(Number(value.toFixed(places)));
}

/** A value scaled by steps of `base` (1000 or 1024) with their suffixes. */
function scaled(value: number, base: number, suffixes: string[], decimals: number | null | undefined): string {
  let at = 0;
  let v = value;
  while (Math.abs(v) >= base && at < suffixes.length - 1) {
    v /= base;
    at += 1;
  }
  return `${round(v, decimals)} ${suffixes[at]}`;
}

/** A duration in seconds as it reads best: ms under a second, then s, min, h, days. */
function duration(secs: number, decimals: number | null | undefined): string {
  const abs = Math.abs(secs);
  if (abs === 0) return '0 s';
  if (abs < 1e-3) return `${round(secs * 1e6, decimals)} µs`;
  if (abs < 1) return `${round(secs * 1000, decimals)} ms`;
  if (abs < 60) return `${round(secs, decimals)} s`;
  if (abs < 3600) return `${round(secs / 60, decimals)} min`;
  if (abs < 86_400) return `${round(secs / 3600, decimals)} h`;
  return `${round(secs / 86_400, decimals)} days`;
}

const RATES: Record<string, string> = {
  reqps: 'req/s',
  rps: 'req/s',
  ops: 'ops/s',
  opm: 'ops/min',
  wps: 'wr/s',
  rdps: 'rd/s',
  iops: 'io/s',
  cps: 'c/s',
  celsius: '°C',
  fahrenheit: '°F',
  hertz: 'Hz',
  watt: 'W',
};

const dateTime = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const relative = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' });

/** A time (ms) from now: `3 hours ago`, `in 2 days`. */
export function fromNow(at: number, now = Date.now()): string {
  const secs = Math.round((at - now) / 1000);
  const steps: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, 'second'],
    [3600, 'minute'],
    [86_400, 'hour'],
    [2_592_000, 'day'],
    [31_536_000, 'month'],
  ];
  let size = 1;
  for (const [limit, unit] of steps) {
    if (Math.abs(secs) < limit) return relative.format(Math.round(secs / size), unit);
    size = limit;
  }
  return relative.format(Math.round(secs / 31_536_000), 'year');
}

/** A value in its unit, as a tile shows it: `12.4 req/s`, `1.2 GiB`, `350 ms`, `99.2%`; a gap is an en dash. */
export function formatValue(value: number | null | undefined, unit?: string | null, decimals?: number | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  const u = unit === 'none' || unit === 'short' ? '' : (unit ?? '');
  if (u === 'dateTimeFromNow') return fromNow(value);
  if (u.startsWith('dateTime')) return dateTime.format(value);
  if (u === 'percent') return `${round(value, decimals)}%`;
  if (u === 'percentunit') return `${round(value * 100, decimals)}%`;
  if (u === 's' || u === 'dtdurations') return duration(value, decimals);
  if (u === 'ms') return duration(value / 1000, decimals);
  if (u === 'µs' || u === 'us') return duration(value / 1e6, decimals);
  if (u === 'ns') return duration(value / 1e9, decimals);
  if (u === 'm') return duration(value * 60, decimals);
  if (u === 'h') return duration(value * 3600, decimals);
  if (u === 'd') return duration(value * 86_400, decimals);
  if (u === 'bytes') return scaled(value, 1024, ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'], decimals);
  if (u === 'decbytes') return scaled(value, 1000, ['B', 'kB', 'MB', 'GB', 'TB', 'PB'], decimals);
  if (u === 'bits') return scaled(value, 1024, ['b', 'Kib', 'Mib', 'Gib', 'Tib'], decimals);
  if (u === 'Bps' || u === 'binBps') return scaled(value, 1000, ['B/s', 'kB/s', 'MB/s', 'GB/s', 'TB/s'], decimals);
  if (u === 'bps' || u === 'binbps') return scaled(value, 1000, ['b/s', 'kb/s', 'Mb/s', 'Gb/s', 'Tb/s'], decimals);
  if (u.startsWith('currency')) {
    const code = u.slice('currency'.length).toUpperCase();
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(value);
    } catch {
      return `${round(value, decimals)} ${code}`;
    }
  }
  if (u.startsWith('suffix:')) return `${round(value, decimals)}${u.slice('suffix:'.length)}`;
  if (u.startsWith('prefix:')) return `${u.slice('prefix:'.length)}${round(value, decimals)}`;
  const rate = RATES[u];
  const number =
    Math.abs(value) >= 1000
      ? scaled(value, 1000, ['', 'K', 'M', 'B', 'T'], decimals).replace(' ', '')
      : round(value, decimals);
  if (rate) return `${number} ${rate}`;
  return u ? `${number} ${u}` : number;
}

/** The colour of a value: the highest step it reaches; none without thresholds or a value. */
export function thresholdColor(
  value: number | null | undefined,
  thresholds: MetricThreshold[] | undefined,
): MetricColor | null {
  if (value === null || value === undefined || !thresholds?.length) return null;
  let color: MetricColor | null = null;
  for (const step of thresholds) {
    if (step.value === null || step.value === undefined || value >= step.value) color = step.color;
  }
  return color;
}

/** A series summed up into one value: its last (the default), first, mean, max, min or sum; gaps left out. */
export function reduceSeries(series: MetricSeries | undefined, how: MetricReduce | null | undefined): number | null {
  const values = (series?.points ?? []).map((p) => p[1]).filter((v): v is number => v !== null);
  if (values.length === 0) return null;
  switch (how ?? 'last') {
    case 'first':
      return values[0] ?? null;
    case 'mean':
      return values.reduce((a, b) => a + b, 0) / values.length;
    case 'max':
      return Math.max(...values);
    case 'min':
      return Math.min(...values);
    case 'sum':
      return values.reduce((a, b) => a + b, 0);
    default:
      return values.at(-1) ?? null;
  }
}

/** A table's columns: the labels its rows carry, the metric's name aside, in the order they first show. */
export function labelColumns(series: MetricSeries[]): string[] {
  const seen: string[] = [];
  for (const s of series)
    for (const key of Object.keys(s.labels)) if (key !== '__name__' && !seen.includes(key)) seen.push(key);
  return seen;
}

/** A gauge's share of its arc, from min to max (0 to 100 when unset), kept between 0 and 1. */
export function gaugeShare(value: number | null, min?: number | null, max?: number | null): number {
  if (value === null) return 0;
  const lo = min ?? 0;
  const hi = max ?? 100;
  if (hi <= lo) return 0;
  return Math.min(1, Math.max(0, (value - lo) / (hi - lo)));
}

/** The variables a query still holds (`$cluster`, `${pod}`, `[[job]]`), Grafana's own aside: they need a value. */
export function unfilledVariables(expr: string): string[] {
  const names = new Set<string>();
  for (const m of expr.matchAll(
    /\$\{([A-Za-z_]\w*)(?::[^}]*)?\}|\[\[([A-Za-z_]\w*)(?::[^\]]*)?\]\]|\$([A-Za-z_]\w*)/g,
  )) {
    const name = m[1] ?? m[2] ?? m[3];
    if (name && !name.startsWith('__')) names.add(name);
  }
  return [...names];
}
