import type {
  GrafanaImport,
  MetricQuery,
  MetricsAnswer,
  MetricSeries,
  MetricThreshold,
  ProfileBlock,
  ProfileBlockKind,
  ProjectPage,
} from './api';
import { DEFAULT_RANGE, parseDuration } from './metrics';
import { newBlock } from './profile';

/**
 * The demo's metrics (`pnpm dev:web`): believable series for Halden's queries, drawn from what each asks (a rate by
 * status, a latency quantile, an error ratio, CPU, pod restarts), steady from one read to the next. And a light
 * Grafana import, the same shape as `grafana.rs`'s, for a dashboard pasted in the browser.
 */

/** A number from a text, the same each time. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

/** A smooth wave with a little noise, around `base`, the same for the same seed and time. */
function wave(seed: number, at: number, base: number, swing: number): number {
  const hours = at / 3_600_000;
  const daily = Math.sin((hours / 24) * 2 * Math.PI + seed * 6);
  const fast = Math.sin(hours * 1.7 + seed * 11) * 0.3;
  const noise = (hash(`${seed}:${Math.round(at / 60_000)}`) - 0.5) * 0.25;
  return Math.max(0, base * (1 + swing * (daily + fast + noise)));
}

const BY_VALUES: Record<string, string[]> = {
  status: ['200', '304', '404', '500'],
  pod: ['checkout-7d9f8-k2x4p', 'checkout-7d9f8-q8m1z', 'payments-5c8b6-r4t7w', 'payments-5c8b6-v9n2c'],
  region: ['eu-west-1', 'eu-central-1', 'us-east-1'],
  route: ['/cart', '/checkout', '/payment', '/receipt'],
  instance: ['10.0.4.12:9090', '10.0.4.13:9090'],
};

/** What a query is about, from its words: the level and spread of its values. */
function shapeOf(expr: string): { base: number; swing: number } {
  const e = expr.toLowerCase();
  if (e.includes('histogram_quantile')) {
    const q = Number(/histogram_quantile\(\s*([\d.]+)/.exec(e)?.[1] ?? 0.9);
    const base = [0.42, 0.21, 0.08][[0.99, 0.9, 0].findIndex((at) => q >= at)] ?? 0.08;
    return { base, swing: 0.25 };
  }
  if (e.includes('5..') && e.includes('/')) return { base: 0.0042, swing: 0.6 };
  if (e.includes('cpu')) return { base: e.startsWith('100') ? 58 : 0.58, swing: 0.2 };
  if (e.includes('restarts')) return { base: 1, swing: 1 };
  if (e.includes('memory') || e.includes('bytes')) return { base: 6.4e8, swing: 0.1 };
  if (e.includes('rate(') || e.includes('increase(')) return { base: 140, swing: 0.35 };
  return { base: 1, swing: 0.05 };
}

function fillLegend(legend: string | null | undefined, labels: Record<string, string>, fallback: string): string {
  if (!legend) return fallback;
  return legend.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => labels[key] ?? '');
}

/** A block's series in the demo. */
export function sampleMetrics(
  queries: MetricQuery[],
  range: string | null,
  instant: boolean,
  points: number,
): MetricsAnswer {
  const secs = parseDuration(range ?? DEFAULT_RANGE) ?? 21_600;
  const step = Math.max(1, Math.floor(secs / Math.min(1000, Math.max(10, points))));
  const to = Math.floor(Date.now() / 1000 / step) * step;
  const from = to - secs;
  const series: MetricSeries[] = [];
  queries.forEach((q, query) => {
    const by = /\bby\s*\(\s*(\w+)/.exec(q.expr)?.[1];
    // Grouped by a label the demo knows; a quantile's `by (le)` is summed away.
    const values: (string | null)[] = (by && BY_VALUES[by]) || [null];
    const shape = shapeOf(q.expr);
    values.forEach((value, i) => {
      const labels: Record<string, string> = by && value ? { [by]: value } : {};
      const seed = hash(`${q.expr}|${value ?? ''}`);
      // A few groups share the traffic, the first the most (200s, the busiest pod).
      let share = 1;
      if (by === 'status') share = [0.86, 0.09, 0.04, 0.01][i] ?? 0.02;
      else if (values.length > 1) share = 1 / (i + 1.4);
      const base = by === 'pod' && shape.base === 1 ? ([0, 1, 4, 0][i] ?? 0) : shape.base * share;
      const at = (t: number): [number, number | null] => [
        t * 1000,
        Number(wave(seed, t * 1000, base, shape.swing).toFixed(6)),
      ];
      const pts: [number, number | null][] = instant
        ? [[to * 1000, base === 0 ? 0 : Math.round(wave(seed, to * 1000, base, shape.swing) * 100) / 100]]
        : Array.from({ length: Math.floor(secs / step) + 1 }, (_, k) => at(from + k * step));
      series.push({
        name: fillLegend(q.legend, labels, by && value ? `{${by}="${value}"}` : 'value'),
        query,
        labels,
        points: pts,
      });
    });
  });
  return { series, errors: [], from: from * 1000, to: to * 1000, step };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

const KINDS: Record<string, ProfileBlockKind> = {
  timeseries: 'metricSeries',
  graph: 'metricSeries',
  stat: 'metricStat',
  singlestat: 'metricStat',
  gauge: 'metricGauge',
  bargauge: 'metricGauge',
  table: 'metricTable',
  text: 'note',
  row: 'heading',
};

const colorOf = (c: string): MetricThreshold['color'] =>
  (['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const).find((n) => c.toLowerCase().includes(n)) ?? 'gray';

/** A Grafana dashboard as a page, in the demo: the common panels, their places, queries and variables. */
export function sampleGrafanaImport(text: string, substitute: boolean): GrafanaImport {
  let value: Json;
  try {
    value = obj(JSON.parse(text));
  } catch (e) {
    throw new Error(`This is not JSON: ${e instanceof Error ? e.message : String(e)}.`);
  }
  const dashboard = obj(value.dashboard).panels ? obj(value.dashboard) : value;
  if (!dashboard.panels) throw new Error('This is not a Grafana dashboard: it has no panels.');
  const values = new Map<string, string>();
  for (const v of list(obj(dashboard.templating).list).map(obj)) {
    const name = str(v.name);
    const current = obj(v.current).value;
    const picked = Array.isArray(current) ? current.map(String) : [current].filter((c) => c !== undefined).map(String);
    if (!name || !substitute || v.type === 'datasource' || picked.length === 0) continue;
    let one = picked.length > 1 ? `(${picked.join('|')})` : (picked[0] ?? '');
    if (picked.includes('$__all')) one = '.*';
    values.set(name, one);
  }
  const used = new Map<string, string | null>();
  const fill = (t: string) =>
    t.replace(
      /\$\{([A-Za-z_]\w*)(?::[^}]*)?\}|\[\[([A-Za-z_]\w*)\]\]|\$([A-Za-z_]\w*)/g,
      (whole, a?: string, b?: string, c?: string) => {
        const name = a ?? b ?? c ?? '';
        if (name.startsWith('__')) return whole;
        const v = values.get(name) ?? null;
        used.set(name, v);
        return v ?? whole;
      },
    );
  const panels: Json[] = [];
  const pos = (p: Json) => obj(p.gridPos);
  const order = (a: Json, b: Json) =>
    Number(pos(a).y ?? 0) - Number(pos(b).y ?? 0) || Number(pos(a).x ?? 0) - Number(pos(b).x ?? 0);
  for (const p of list(dashboard.panels).map(obj).sort(order)) {
    panels.push(p);
    panels.push(...list(p.panels).map(obj).sort(order));
  }
  const notes: string[] = [];
  const blocks: ProfileBlock[] = panels.slice(0, 80).map((p, i) => {
    const g = pos(p);
    const x = Number(g.x ?? 0);
    const w = Math.max(1, Math.round(((x + Number(g.w ?? 12)) * 6) / 24) - Math.round((x * 6) / 24));
    const h = Math.min(3, Math.max(1, Math.round((Number(g.h ?? 8) * 38) / 160)));
    const title = fill(str(p.title) ?? `Panel ${i + 1}`);
    const kind = KINDS[str(p.type) ?? ''];
    const base = { id: `b${i + 1}`, w, h, title };
    if (kind === 'heading') return newBlock('heading', { ...base, w: 6, h: 1, title: null, text: title });
    if (kind === 'note') return newBlock('note', { ...base, text: fill(str(obj(p.options).content) ?? '') });
    const queries = list(p.targets)
      .map(obj)
      .filter((t) => t.hide !== true && str(t.expr))
      .map((t) => ({
        expr: fill(str(t.expr) ?? ''),
        legend: str(t.legendFormat) === '__auto' ? null : str(t.legendFormat),
      }));
    if (!kind || queries.length === 0) {
      const why = kind ? 'it has no Prometheus query' : `AVA does not draw ${String(p.type)} panels yet`;
      notes.push(`“${title}” became a note: ${why}.`);
      return newBlock('note', { ...base, text: `**${title}** was a Grafana *${String(p.type)}* panel: ${why}.` });
    }
    const defaults = obj(obj(p.fieldConfig).defaults);
    const unit = str(defaults.unit);
    return newBlock(kind, {
      ...base,
      queries,
      unit: unit && unit !== 'short' && unit !== 'none' ? unit : null,
      thresholds: list(obj(defaults.thresholds).steps)
        .map(obj)
        .map((s) => ({ value: typeof s.value === 'number' ? s.value : null, color: colorOf(str(s.color) ?? 'green') })),
      min: typeof defaults.min === 'number' ? defaults.min : null,
      max: typeof defaults.max === 'number' ? defaults.max : null,
      refresh: str(dashboard.refresh) || null,
    });
  });
  const variables = [...used.entries()].map(([name, v]) => ({ name, value: v }));
  const left = variables.filter((v) => v.value === null).map((v) => `$${v.name}`);
  if (left.length)
    notes.push(
      `${left.join(', ')} ${left.length === 1 ? 'is' : 'are'} left as written: put ${left.length === 1 ? 'its value' : 'their values'} in the queries.`,
    );
  const doc = { title: str(dashboard.title) ?? 'Grafana dashboard', columns: 6, blocks };
  return { doc, yaml: asYaml(doc), panels: panels.length, variables, notes };
}

/** A scalar as YAML writes it: plain when it reads back the same, quoted otherwise, a block for several lines. */
function scalar(value: unknown, indent: string): string {
  if (typeof value !== 'string') return String(value);
  if (value.includes('\n'))
    return `|-\n${value
      .split('\n')
      .map((l) => `${indent}  ${l}`)
      .join('\n')}`;
  const plain = /^[\w./()-][^:#{}[\],&*!|>'"%@`]*$/.test(value) && !/^(true|false|null|~|[-+]?[\d.]+)$/i.test(value);
  return plain && value.trim() === value ? value : `'${value.replaceAll("'", "''")}'`;
}

/** A value as block YAML; what is unset (null, false, an empty list) left out, as `pages.rs` writes pages. */
function yamlOf(value: unknown, indent = ''): string {
  const shown = (v: unknown) => v !== null && v !== undefined && v !== false && !(Array.isArray(v) && v.length === 0);
  if (Array.isArray(value))
    return value
      .map((item) => {
        const body = yamlOf(item, `${indent}  `).trimStart();
        return `${indent}- ${body}`;
      })
      .join('\n');
  if (value && typeof value === 'object')
    return Object.entries(value)
      .filter(([, v]) => shown(v))
      .map(([k, v]) =>
        v && typeof v === 'object'
          ? `${indent}${k}:\n${yamlOf(v, Array.isArray(v) ? indent : `${indent}  `)}`
          : `${indent}${k}: ${scalar(v, indent)}`,
      )
      .join('\n');
  return `${indent}${scalar(value, indent)}`;
}

/** A page's YAML in the demo, under AVA's header. */
export function asYaml(doc: Pick<ProjectPage, 'title' | 'columns' | 'blocks'>, header = 'An AVA page'): string {
  return `# ${header}.\n${yamlOf(doc)}\n`;
}
