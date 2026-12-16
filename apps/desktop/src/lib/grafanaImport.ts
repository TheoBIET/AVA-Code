import type {
  DataSource,
  FieldOverride,
  GrafanaDatasource,
  GrafanaImport,
  MetricColor,
  MetricReduce,
  MetricQuery,
  MetricThreshold,
  PageDoc,
  PageSource,
  PageVariable,
  ProfileBlock,
  ProfileBlockKind,
  ProjectPage,
  VarOption,
} from './api';
import { canRun, typeLabel } from './dataSources';
import { classicOf } from './grafanaV2';
import { COLORS, DEFAULT_RANGE } from './metrics';
import { ALL, customOptions } from './pageVariables';
import { newBlock } from './profile';

/**
 * A Grafana dashboard's JSON as a page: `grafana.rs`'s `import` line for line, for the browser preview (`pnpm
 * dev:web`), where there is no Rust. Both are checked against the same fixtures and the answers Rust gives them
 * (`src-tauri/fixtures/grafana/imports.expected.json`, `grafanaImport.test.ts` and `grafana.rs`'s
 * `imports_as_the_goldens_say`): a change to one that the other does not follow fails a test. Free of React.
 */

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Json => (isObj(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const uint = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
/** A JSON pointer's value (`/a/b/0`), as serde_json's `pointer`. */
function at(value: unknown, pointer: string): unknown {
  let current: unknown = value;
  for (const key of pointer.split('/').slice(1)) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(key)) return undefined;
      current = current[Number(key)];
    } else if (isObj(current)) current = current[key];
    else return undefined;
    if (current === undefined) return undefined;
  }
  return current;
}
/** `a`, or `b` when `a` is not there at all: serde_json's `get(…).or_else(…)` (a `null` stops it). */
const or = (a: unknown, b: () => unknown) => (a === undefined ? b() : a);
const chars = (text: string, n: number) => Array.from(text).slice(0, n).join('');
const trimmed = (v: string | null | undefined) => {
  const t = v?.trim();
  return t || null;
};

/** Grafana's grid is 24 columns of cells about 38 px high; a page's rows are about 160 px high. */
const GRAFANA_COLUMNS = 24;
const GRAFANA_ROW = 38;
const PAGE_ROW = 160;
const MAX_BLOCKS = 80;
/** The grids a page may have (`pages::GRIDS`). */
const GRIDS = [6, 12, 24];
const MAX_ROWS = 3;
const MIN_REFRESH = 10;
const MAX_RANGE = 400 * 86_400;
/** The page's name for the data source of panels that name none: the dashboard's default. */
export const DEFAULT_DS = 'default';
const VARIABLE_KINDS: PageVariable['type'][] = ['custom', 'constant', 'textbox', 'interval', 'query'];
const METRIC_KINDS = ['metricSeries', 'metricStat', 'metricGauge', 'metricTable'];
const REDUCERS: MetricReduce[] = ['last', 'first', 'mean', 'max', 'min', 'sum'];
const isKind = (t: string): t is PageVariable['type'] => VARIABLE_KINDS.some((k) => k === t);
const isColor = (c: string): c is MetricColor => COLORS.some((k) => k === c);
const isReducer = (r: string): r is MetricReduce => REDUCERS.some((k) => k === r);

// Durations, as `metrics.rs` reads and writes them.

function parseDuration(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  let total = 0;
  let number = '';
  let any = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i] ?? '';
    if (c >= '0' && c <= '9') {
      number += c;
      continue;
    }
    let unit: number;
    if (c === 'm' && t[i + 1] === 's') {
      i++;
      unit = 0;
    } else {
      const units: Record<string, number> = { s: 1, m: 60, h: 3_600, d: 86_400, w: 604_800, y: 31_536_000 };
      const u = units[c];
      if (u === undefined) return null;
      unit = u;
    }
    if (!number) return null;
    total += Number(number) * unit;
    number = '';
    any = true;
  }
  return any && !number ? total : null;
}

function formatDuration(secs: number): string {
  for (const [unit, size] of [
    ['d', 86_400],
    ['h', 3_600],
    ['m', 60],
  ] as const) {
    if (secs >= size && secs % size === 0) return `${secs / size}${unit}`;
  }
  return `${secs}s`;
}

const window = (secs: number) => formatDuration(Math.min(MAX_RANGE, Math.max(60, secs)));

function cleanRange(range: string): string {
  const secs = parseDuration(range);
  if (secs === null || secs < 60 || secs > MAX_RANGE)
    throw new Error(`“${range}” is not a time range: a duration such as 15m, 6h, 7d, between a minute and 400 days.`);
  return range.trim();
}

function cleanRefresh(refresh: string): string | null {
  const r = refresh.trim();
  if (!r || r === 'off') return null;
  const secs = parseDuration(r);
  if (secs === null) throw new Error(`“${r}” is not a refresh: off, or a duration such as 30s, 1m, 5m.`);
  return secs < MIN_REFRESH ? `${MIN_REFRESH}s` : r;
}

// Data sources.

/** The project's source a data source of the dashboard is mapped to at first: a Grafana source, else one that runs it. */
function defaultSource(ds: PageSource, sources: DataSource[]): string | null {
  const found =
    sources.find((s) => s.type === 'grafana') ??
    sources.find((s) => !!ds.type && canRun(s, ds.type)) ??
    (ds.type ? undefined : sources[0]);
  return found?.id ?? null;
}

type Named =
  | { kind: 'inherit' }
  | { kind: 'mixed' }
  | { kind: 'builtin'; name: string }
  | { kind: 'source'; ds: PageSource };

type Sources = {
  /** `${DS_…}` inputs: their plugin and label. */
  inputs: Map<string, [string, string]>;
  /** Data source variables: their plugin and current value. */
  variables: Map<string, [string, string | null]>;
};

function named(sources: Sources, source: unknown): Named {
  const byName = (text: string): Named => {
    const t = text.trim();
    let inner = t;
    while (inner.startsWith('${')) inner = inner.slice(2);
    while (inner.startsWith('$')) inner = inner.slice(1);
    while (inner.endsWith('}')) inner = inner.slice(0, -1);
    const input = sources.inputs.get(inner);
    if (input) return { kind: 'source', ds: { uid: t, type: input[0], name: input[1] } };
    const variable = t.startsWith('$') ? sources.variables.get(inner) : undefined;
    if (variable)
      return { kind: 'source', ds: { uid: t, type: variable[0], name: variable[1], grafanaUid: variable[1] } };
    return { kind: 'source', ds: { uid: t, name: t } };
  };
  if (source === undefined || source === null) return { kind: 'inherit' };
  if (typeof source === 'string') {
    if (source === '' || source === 'default') return { kind: 'inherit' };
    if (source === '-- Mixed --') return { kind: 'mixed' };
    if (source.startsWith('-- ')) return { kind: 'builtin', name: source };
    return byName(source);
  }
  if (isObj(source)) {
    const kind = str(source.type) || null;
    const uid = str(source.uid) ?? '';
    if (uid === '-- Mixed --') return { kind: 'mixed' };
    if ((kind === 'datasource' && ['grafana', '-- Grafana --', '-- Dashboard --'].includes(uid)) || uid === '__expr__')
      return { kind: 'builtin', name: uid };
    if (kind === '__expr__') return { kind: 'builtin', name: '__expr__' };
    if (uid === '')
      return kind ? { kind: 'source', ds: { uid: `${DEFAULT_DS}:${kind}`, type: kind } } : { kind: 'inherit' };
    const found = byName(uid);
    if (found.kind === 'source' && !found.ds.type)
      return { kind: 'source', ds: { ...found.ds, type: kind, name: null } };
    return found;
  }
  return { kind: 'inherit' };
}

/** The page's map of data sources, built as the dashboard names them, each mapped to a project's source. */
class Mapper {
  list: PageSource[] = [];
  uses: Record<string, number> = {};
  constructor(
    private sources: DataSource[],
    private previous: PageDoc | null,
    private chosen: Record<string, string>,
  ) {}

  /** Adds a data source to the map (once), and gives its uid. */
  add(ds: PageSource): string {
    const known = this.list.find((d) => d.uid === ds.uid);
    if (known) {
      if (!known.type) known.type = ds.type ?? null;
      return known.uid;
    }
    const before = this.previous?.datasources?.find((d) => d.uid === ds.uid);
    const entry: PageSource = { ...ds };
    if (Object.hasOwn(this.chosen, ds.uid)) entry.source = this.chosen[ds.uid] || null;
    else {
      const kept = before?.source && this.sources.some((s) => s.id === before.source) ? before.source : null;
      entry.source = kept ?? defaultSource(ds, this.sources);
    }
    if (before?.grafanaUid) entry.grafanaUid = before.grafanaUid;
    this.list.push(entry);
    return entry.uid;
  }

  addDefault(): string {
    return this.add({ uid: DEFAULT_DS, name: "The dashboard's default" });
  }

  used(uid: string) {
    this.uses[uid] = (this.uses[uid] ?? 0) + 1;
  }
}

// Variables.

function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value === 'number') return [String(value)];
  if (Array.isArray(value))
    return value.flatMap((v) => {
      if (typeof v === 'string') return [v];
      return typeof v === 'number' ? [String(v)] : [];
    });
  return [];
}

/** A query variable's query: a string, or the object newer Grafanas keep (`{ query }`, `{ rawSql }`). */
function queryText(query: unknown): string | null {
  let text: string | null = null;
  if (typeof query === 'string') text = query;
  else if (isObj(query)) text = ['rawSql', 'query', 'expr'].map((k) => str(query[k])).find((q) => q !== null) ?? null;
  return text && text.trim() ? text : null;
}

/** The page's variables, checked as `metrics_vars::clean` checks them. */
function cleanVariables(variables: PageVariable[]) {
  if (variables.length > 30) throw new Error('A page has 30 variables at most.');
  const seen: string[] = [];
  for (const v of variables) {
    v.name = v.name.trim().replace(/^\$+/, '');
    const fine = /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.name) && !v.name.startsWith('__');
    if (!fine) throw new Error(`“${v.name}” is not a variable's name: letters, digits and _, not starting with __.`);
    if (seen.includes(v.name)) throw new Error(`Two variables are called ${v.name}.`);
    seen.push(v.name);
    const type = v.type.trim().toLowerCase();
    if (!isKind(type)) throw new Error(`$${v.name}'s type is one of ${VARIABLE_KINDS.join(', ')}, not “${type}”.`);
    v.type = type;
    v.label = trimmed(v.label);
    v.query = v.query?.trim() ? v.query : null;
    v.datasource = v.datasource?.trim() ? v.datasource : null;
    v.regex = v.regex?.trim() ? v.regex : null;
    if (v.type === 'custom' || v.type === 'interval') v.options = customOptions(v.query ?? '');
    if (v.type !== 'query') {
      v.datasource = null;
      v.regex = null;
    }
    if (['constant', 'textbox', 'interval'].includes(v.type)) {
      v.multi = false;
      v.includeAll = false;
    }
    if (!v.includeAll) v.allValue = null;
    v.options = v.options.slice(0, 1_000);
    v.current = v.current.filter((c) => v.includeAll || c !== ALL);
    if (!v.multi && v.current.length > 1) v.current = v.current.slice(0, 1);
  }
}

/** The dashboard's variables as the page's; the data source variables and what AVA does not take noted. */
function readVariables(dashboard: Json, sources: Sources, map: Mapper, notes: string[]): PageVariable[] {
  let out: PageVariable[] = [];
  for (const raw of list(at(dashboard, '/templating/list'))) {
    const v = obj(raw);
    const name = str(v.name);
    if (name === null) continue;
    const kind = str(v.type) ?? 'custom';
    if (kind === 'datasource') continue;
    if (!isKind(kind)) {
      notes.push(`$${name} is a Grafana ${kind} variable: AVA leaves it out.`);
      continue;
    }
    let current = stringsOf(at(v, '/current/value'));
    if (kind === 'interval' && current.some((c) => c.startsWith('$__auto'))) current = ['$__auto'];
    const options: VarOption[] = list(v.options)
      .flatMap((o): VarOption[] => {
        const value = stringsOf(obj(o).value)[0];
        if (value === undefined) return [];
        return [{ text: stringsOf(obj(o).text)[0] ?? value, value }];
      })
      .filter((o) => o.value !== ALL);
    let datasource: string | null = null;
    if (kind === 'query') {
      const n = named(sources, v.datasource);
      if (n.kind === 'source') datasource = map.add(n.ds);
      else if (n.kind === 'inherit') datasource = map.addDefault();
    }
    out.push({
      name,
      type: kind,
      label: str(v.label),
      query: kind === 'query' ? (queryText(v.query) ?? str(v.definition)) : queryText(v.query),
      datasource,
      regex: str(v.regex),
      multi: bool(v.multi) ?? false,
      includeAll: bool(v.includeAll) ?? false,
      allValue: str(v.allValue) || null,
      current,
      options,
      hide: uint(v.hide) === 2,
    });
  }
  try {
    cleanVariables(out);
  } catch (e) {
    notes.push(`The dashboard's variables are left out: ${e instanceof Error ? e.message : String(e)}`);
    out = [];
  }
  return out;
}

// Panels.

type Pos = { x: number; y: number; w: number; h: number };

function posOf(panel: unknown): Pos {
  const n = (key: string, d: number) => num(obj(obj(panel).gridPos)[key]) ?? d;
  return { x: n('x', 0), y: n('y', 0), w: n('w', 12), h: n('h', 8) };
}

/** The page's grid for the dashboard's panels: the coarsest of 6, 12 or 24 columns their edges all fall on. */
export function gridOf(panels: unknown[]): number {
  const edges = panels
    .filter((p) => str(obj(p).type) !== 'row')
    .flatMap((p) => {
      const pos = posOf(p);
      return [pos.x, pos.w];
    });
  for (const columns of GRIDS) {
    const cell = GRAFANA_COLUMNS / columns;
    if (edges.every((e) => Math.abs(e / cell - Math.round(e / cell)) < 1e-9)) return columns;
  }
  return GRIDS[GRIDS.length - 1] ?? 24;
}

/** Rust's `f64::round`: half away from zero. */
const round = (v: number) => Math.sign(v) * Math.round(Math.abs(v));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A panel's size on a page of `columns`: the page's columns its edges fall on, its height in the page's rows. */
function sizeOf(pos: Pos, columns: number): [number, number] {
  const scale = columns / GRAFANA_COLUMNS;
  const start = round(pos.x * scale);
  const end = round((pos.x + pos.w) * scale);
  const w = clamp(end - start, 1, columns);
  const h = clamp(round((pos.h * GRAFANA_ROW) / PAGE_ROW), 1, 3);
  return [Math.trunc(w), Math.trunc(h)];
}

function rgbOf(c: string): [number, number, number] | null {
  if (c.startsWith('#')) {
    let hex = c.slice(1);
    hex = hex.length === 3 ? Array.from(hex, (ch) => ch + ch).join('') : Array.from(hex).slice(0, 6).join('');
    if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
    const n = parseInt(hex, 16);
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
  }
  let inner: string | null = null;
  if (c.startsWith('rgba(')) inner = c.slice(5);
  else if (c.startsWith('rgb(')) inner = c.slice(4);
  if (inner === null) return null;
  const parts = inner
    .replace(/\)+$/, '')
    .split(',')
    .slice(0, 3)
    .map((p) => p.trim())
    .filter((p) => p !== '' && Number.isFinite(Number(p)))
    .map(Number);
  return parts.length === 3 ? [(parts[0] ?? 0) / 255, (parts[1] ?? 0) / 255, (parts[2] ?? 0) / 255] : null;
}

/** A colour of Grafana's (a name, `dark-red`, `#EAB839`, `rgb(…)`) as one of AVA's threshold colours. */
export function colorOf(color: string): MetricColor {
  const c = color.trim().toLowerCase();
  for (const name of ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const) if (c.includes(name)) return name;
  const rgb = rgbOf(c);
  if (!rgb) return 'gray';
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 0.12) return 'gray';
  const d = max - min;
  let hue: number;
  if (Math.abs(max - r) < Number.EPSILON) hue = 60 * ((g - b) / d);
  else if (Math.abs(max - g) < Number.EPSILON) hue = 60 * ((b - r) / d + 2);
  else hue = 60 * ((r - g) / d + 4);
  if (hue < 0) hue += 360;
  if (!(hue >= 15 && hue < 330)) return 'red';
  if (hue < 38) return 'orange';
  if (hue < 70) return 'yellow';
  if (hue < 165) return 'green';
  if (hue < 260) return 'blue';
  return 'purple';
}

/** A field of the panel's defaults (`fieldConfig.defaults`). */
const defaultOf = (panel: Json, key: string) => at(panel, `/fieldConfig/defaults/${key}`);

function thresholdsOf(panel: Json, min: number | null, max: number | null, notes: string[]): MetricThreshold[] {
  const title = str(panel.title) ?? 'A panel';
  const steps = defaultOf(panel, 'thresholds/steps');
  if (Array.isArray(steps)) {
    const percent = str(defaultOf(panel, 'thresholds/mode')) === 'percentage';
    if (percent && steps.length > 1)
      notes.push(`“${title}”: its thresholds were percentages, now values between its min and max.`);
    const lo = min ?? 0;
    const hi = max ?? 100;
    return steps.slice(0, 10).map((step) => {
      const value = num(obj(step).value);
      return {
        value: value !== null && percent ? lo + (value / 100) * (hi - lo) : value,
        color: colorOf(str(obj(step).color) ?? 'green'),
      };
    });
  }
  // Grafana 6's singlestat.
  const values = (str(panel.thresholds) ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '' && Number.isFinite(Number(v)))
    .map(Number);
  const colors = list(panel.colors).flatMap((c) => (typeof c === 'string' ? [c] : []));
  if (values.length === 0 || colors.length < values.length + 1) return [];
  return [null, ...values].map((value, i) => ({ value, color: colorOf(colors[i] ?? '') }));
}

function unitOf(panel: Json): string | null {
  const raw = or(defaultOf(panel, 'unit'), () => or(at(panel, '/yaxes/0/format'), () => panel.format));
  const u = str(raw);
  if (!u || u === 'none' || u === 'short' || Array.from(u).length > 40) return null;
  return u;
}

function reduceOf(panel: Json): ProfileBlock['reduce'] {
  const calc = str(or(at(panel, '/options/reduceOptions/calcs/0'), () => panel.valueName));
  const map: Record<string, ProfileBlock['reduce']> = {
    mean: 'mean',
    avg: 'mean',
    max: 'max',
    min: 'min',
    sum: 'sum',
    total: 'sum',
    first: 'first',
    firstNotNull: 'first',
  };
  return calc ? (map[calc] ?? null) : null;
}

const KINDS: Record<string, ProfileBlockKind> = {
  timeseries: 'metricSeries',
  graph: 'metricSeries',
  trend: 'metricSeries',
  stat: 'metricStat',
  singlestat: 'metricStat',
  gauge: 'metricGauge',
  bargauge: 'metricGauge',
  table: 'metricTable',
  'table-old': 'metricTable',
  text: 'note',
  row: 'heading',
};

/** The dashboard's window back from now (`now-6h` → `6h`), when it is one. */
function rangeOf(from: string, to: string): string | null {
  if (to.trim() !== 'now') return null;
  const f = from.trim();
  if (!f.startsWith('now-')) return null;
  const back = f.slice(4).split('/')[0] ?? '';
  const secs = parseDuration(back);
  return secs === null ? null : window(secs);
}

/** Keys of a Grafana target that AVA keeps elsewhere, or that only Grafana's editors read. */
const TARGET_NOISE = [
  'refId',
  'datasource',
  'hide',
  'legendFormat',
  'format',
  'rawSql',
  'expr',
  'query',
  'sql',
  'editorMode',
  'rawQuery',
  'exemplar',
  'intervalFactor',
  'table',
  'group',
  'select',
];

function textOf(target: Json): [string, string | null] | null {
  for (const key of ['rawSql', 'expr', 'query', 'target']) {
    const text = str(target[key]);
    if (text && text.trim()) return [text.trim(), key === 'expr' ? null : key];
  }
  return null;
}

/** A block's overrides, checked as `metrics::clean_fields` checks them. */
function cleanFields(fields: FieldOverride[]): FieldOverride[] {
  if (fields.length > 100) throw new Error('A block has 100 field overrides at most.');
  for (const f of fields) {
    f.name = f.name.trim();
    f.rename = trimmed(f.rename);
    const unit = trimmed(f.unit);
    f.unit = unit && Array.from(unit).length <= 40 ? unit : null;
    f.decimals = f.decimals === null || f.decimals === undefined ? null : Math.min(10, f.decimals);
    const color = trimmed(f.color)?.toLowerCase() ?? null;
    if (color !== null && !isColor(color))
      throw new Error(`A field's colour is one of ${COLORS.join(', ')}, not “${color}”.`);
    f.color = color;
  }
  return fields.filter(
    (f) =>
      f.name !== '' &&
      (f.rename != null || f.unit != null || f.decimals != null || f.color != null || f.hidden === true),
  );
}

/** A panel's overrides by name and its table's renamed or hidden columns; the rest noted. */
function fieldsOf(panel: Json, label: string, notes: string[]): FieldOverride[] {
  let fields: FieldOverride[] = [];
  const indexOf = (name: string) => {
    const i = fields.findIndex((f) => f.name === name);
    if (i !== -1) return i;
    fields.push({ name, rename: null, unit: null, decimals: null, color: null, hidden: false });
    return fields.length - 1;
  };
  const skipped: string[] = [];
  const set: [number, string, unknown][] = [];
  for (const o of list(at(panel, '/fieldConfig/overrides'))) {
    const matcher = str(at(o, '/matcher/id')) ?? '';
    const name = matcher === 'byName' ? str(at(o, '/matcher/options')) : null;
    if (name === null) {
      skipped.push(matcher);
      continue;
    }
    const i = indexOf(name);
    for (const p of list(obj(o).properties)) {
      const id = str(obj(p).id);
      const value = obj(p).value;
      if (id !== null && value !== undefined) set.push([i, id, value]);
    }
  }
  const transformations: string[] = [];
  for (const t of list(panel.transformations)) {
    const id = str(obj(t).id) ?? '';
    if (id !== 'organize') {
      transformations.push(id);
      continue;
    }
    for (const [name, to] of Object.entries(obj(at(t, '/options/renameByName')))) {
      const text = str(to);
      if (text) {
        const field = fields[indexOf(name)];
        if (field) field.rename = text;
      }
    }
    for (const [name, hidden] of Object.entries(obj(at(t, '/options/excludeByName')))) {
      if (hidden === true) {
        const field = fields[indexOf(name)];
        if (field) field.hidden = true;
      }
    }
  }
  for (const [i, id, value] of set) {
    const f = fields[i];
    if (!f) continue;
    if (id === 'displayName' || id === 'displayNameFromDS') f.rename = str(value);
    else if (id === 'unit') f.unit = str(value);
    else if (id === 'decimals') f.decimals = uint(value) === null ? null : Math.min(10, uint(value) ?? 0);
    else if (id === 'color') {
      const fixed = str(obj(value).fixedColor);
      f.color = fixed === null ? null : colorOf(fixed);
    } else if (id === 'custom.hidden') f.hidden = bool(value) ?? false;
    else if (id === 'custom.hideFrom') f.hidden = bool(obj(value).viz) ?? false;
  }
  const skippedShown = skipped.filter((m) => m !== '').filter((m, i, all) => i === 0 || all[i - 1] !== m);
  if (skippedShown.length > 0)
    notes.push(`“${label}”: its overrides by ${skippedShown.join(', ')} are left out (AVA keeps those by name).`);
  const left = transformations.filter((t) => t !== '');
  if (left.length > 0) notes.push(`“${label}”: its transformations (${left.join(', ')}) are left out.`);
  try {
    fields = cleanFields(fields);
  } catch {
    // As Rust's `let _ =`: the fields stay as they were.
  }
  return fields;
}

type Context = { sources: Sources; map: Mapper; columns: number; notes: string[] };

function blockOf(c: Context, panel: Json, n: number): ProfileBlock {
  const panelType = str(panel.type) ?? 'panel';
  const title = trimmed(str(panel.title));
  const label = title ?? `Panel ${n}`;
  const [w, h] = sizeOf(posOf(panel), c.columns);
  const block = newBlock('note', { id: `b${n}`, w, h, title });
  if (str(panel.repeat))
    c.notes.push(`“${label}” repeated for each value of a variable in Grafana: AVA shows it once.`);
  if (panel.libraryPanel !== undefined && panel.targets === undefined)
    return unsupported(c, block, label, 'library', "its content lives in Grafana's library");
  const kind = KINDS[panelType];
  if (!kind) return unsupported(c, block, label, panelType, `AVA does not draw ${panelType} panels yet`);
  if (kind === 'heading') return { ...block, kind, w: c.columns, h: 1, text: label, title: null };
  if (kind === 'note') {
    const content = str(or(at(panel, '/options/content'), () => panel.content)) ?? '';
    const mode = str(or(at(panel, '/options/mode'), () => panel.mode)) ?? 'markdown';
    if (mode === 'html') c.notes.push(`“${label}” was HTML: it is kept as written, in a note.`);
    const text = content.trim();
    return { ...block, kind, text: mode === 'code' ? `\`\`\`\n${text}\n\`\`\`` : text };
  }
  return metric(c, block, panel, kind, label);
}

function metric(c: Context, block: ProfileBlock, panel: Json, kind: ProfileBlockKind, label: string): ProfileBlock {
  const panelDs = named(c.sources, panel.datasource);
  let queries: [MetricQuery, string][] = [];
  let builtin = 0;
  let empty = 0;
  for (const raw of list(panel.targets)) {
    const target = obj(raw);
    if (target.hide === true) continue;
    let n = named(c.sources, target.datasource);
    if (n.kind === 'inherit') n = panelDs;
    let uid: string;
    if (n.kind === 'source') uid = c.map.add(n.ds);
    else if (n.kind === 'builtin') {
      builtin += 1;
      continue;
    } else uid = c.map.addDefault();
    const text = textOf(target);
    if (!text) {
      empty += 1;
      continue;
    }
    const [expr, key] = text;
    const legend = str(target.legendFormat);
    const extras = Object.fromEntries(
      Object.entries(target).filter(
        ([k, v]) =>
          !TARGET_NOISE.includes(k) &&
          k !== key &&
          !['where', 'timeColumn', 'metricColumn', 'key', 'instant', 'range'].includes(k) &&
          v !== null,
      ),
    );
    queries.push([
      {
        expr,
        legend: legend && legend !== '__auto' ? legend : null,
        format: str(target.format) || null,
        refId: str(target.refId),
        datasource: null,
        key,
        target: Object.keys(extras).length > 0 ? extras : null,
      },
      uid,
    ]);
  }
  if (queries.length === 0) {
    const why =
      builtin > 0 ? "it reads Grafana's own data (test data, expressions), which AVA can't run" : 'it has no query';
    return unsupported(c, block, label, str(panel.type) ?? 'panel', why);
  }
  if (builtin + empty > 0) {
    const skipped = builtin + empty;
    c.notes.push(
      `“${label}”: ${skipped} of its queries ${skipped === 1 ? 'is' : 'are'} left out (Grafana's own data, or no text).`,
    );
  }
  if (queries.length > 8) {
    c.notes.push(`“${label}”: its first 8 queries are kept.`);
    queries = queries.slice(0, 8);
  }
  // The block reads its first query's source; a query on another (a mixed panel) says its own.
  const main = queries[0]?.[1] ?? DEFAULT_DS;
  const seen: string[] = [];
  for (const [q, uid] of queries) {
    if (!seen.includes(uid)) seen.push(uid);
    if (uid !== main) q.datasource = uid;
  }
  for (const uid of seen) c.map.used(uid);
  const min = num(defaultOf(panel, 'min')) ?? num(at(panel, '/gauge/minValue'));
  const max = num(defaultOf(panel, 'max')) ?? num(at(panel, '/gauge/maxValue'));
  const decimals = uint(or(defaultOf(panel, 'decimals'), () => panel.decimals));
  // In `grafana.rs`'s order, for the notes': thresholds, fields, then the time shift.
  const thresholds = thresholdsOf(panel, min, max, c.notes);
  const fields = fieldsOf(panel, label, c.notes);
  const timeFrom = str(panel.timeFrom);
  const secs = timeFrom === null ? null : parseDuration(timeFrom.replace(/^(now-)+/, ''));
  if (str(panel.timeShift)) c.notes.push(`“${label}”: its time shift is left out.`);
  return {
    ...block,
    kind,
    datasource: main,
    queries: queries.map(([q]) => q),
    unit: unitOf(panel),
    min,
    max,
    decimals: decimals === null ? null : Math.min(10, decimals),
    thresholds,
    reduce: kind === 'metricStat' || kind === 'metricGauge' ? reduceOf(panel) : null,
    fields,
    range: secs === null ? null : window(secs),
  };
}

/** A panel AVA does not draw: a note with its title and what it was. */
function unsupported(c: Context, block: ProfileBlock, label: string, what: string, why: string): ProfileBlock {
  c.notes.push(`“${label}” became a note: ${why}.`);
  return { ...block, kind: 'note', title: label, text: `**${label}** was a Grafana *${what}* panel: ${why}.` };
}

/** The panels in reading order: top to bottom, left to right; a collapsed row's own panels after it. */
function panelsInOrder(dashboard: Json): Json[] {
  let top: Json[] = list(dashboard.panels).map(obj);
  const rows = dashboard.rows;
  // Grafana 4's rows: each row's panels, side by side by their `span` (of 12), one row under the other.
  if (top.length === 0 && Array.isArray(rows)) {
    let y = 0;
    for (const raw of rows) {
      const row = obj(raw);
      const text = str(row.height)?.replace(/(px)+$/, '');
      const parsed = text !== undefined && text.trim() === text && text !== '' ? Number(text) : Number.NaN;
      const height = num(row.height) ?? (Number.isFinite(parsed) ? parsed : 250);
      const h = Math.max(3, round(height / 30));
      const title = str(row.title);
      if (title !== null && bool(row.showTitle) === true) {
        top.push({ type: 'row', title, gridPos: { x: 0, y, w: 24, h: 1 } });
        y += 1;
      }
      let x = 0;
      for (const p of list(row.panels)) {
        const w = (num(obj(p).span) ?? 12) * 2;
        top.push({ ...obj(p), gridPos: { x, y, w, h } });
        x += w;
      }
      y += h;
    }
  }
  const order = (a: Json, b: Json) => {
    const pa = posOf(a);
    const pb = posOf(b);
    return pa.y - pb.y || pa.x - pb.x;
  };
  top = [...top].sort(order);
  const out: Json[] = [];
  for (const panel of top) {
    out.push(panel);
    out.push(...list(panel.panels).map(obj).sort(order));
  }
  return out;
}

/** A monitoring block's fields checked as `profile.rs` checks them; other blocks lose them. */
function cleanBlock(block: ProfileBlock, columns: number): ProfileBlock {
  const b: ProfileBlock = {
    ...block,
    w: clamp(block.w, 1, columns),
    h: clamp(block.h, 1, MAX_ROWS),
    title: trimmed(block.title),
    url: trimmed(block.url),
    image: trimmed(block.image),
    items: [],
  };
  if (!METRIC_KINDS.includes(b.kind)) {
    return {
      ...b,
      queries: [],
      unit: null,
      thresholds: [],
      range: null,
      refresh: null,
      min: null,
      max: null,
      decimals: null,
      reduce: null,
      datasource: null,
      fields: [],
    };
  }
  const queries = (b.queries ?? [])
    .map((q) => ({
      ...q,
      expr: q.expr.trim(),
      legend: trimmed(q.legend),
      format: trimmed(q.format),
      refId: trimmed(q.refId),
      datasource: trimmed(q.datasource),
      key: trimmed(q.key) === 'expr' ? null : trimmed(q.key),
      target: q.target && Object.keys(q.target).length > 0 ? q.target : null,
    }))
    .filter((q) => q.expr !== '');
  const thresholds = (b.thresholds ?? []).map((t) => {
    const color = t.color.trim().toLowerCase();
    if (!isColor(color)) throw new Error(`A threshold's colour is one of ${COLORS.join(', ')}, not “${color}”.`);
    return { value: t.value === null || t.value === undefined || !Number.isFinite(t.value) ? null : t.value, color };
  });
  thresholds.sort((x, y) => (x.value ?? -Infinity) - (y.value ?? -Infinity));
  const unit = trimmed(b.unit);
  const written = trimmed(b.reduce);
  if (written !== null && !isReducer(written))
    throw new Error(`A stat sums its series up as one of ${REDUCERS.join(', ')}, not “${written}”.`);
  let reduce: MetricReduce | null = written === 'last' ? null : written;
  if (b.kind !== 'metricStat' && b.kind !== 'metricGauge') reduce = null;
  const range = trimmed(b.range);
  const refresh = trimmed(b.refresh);
  return {
    ...b,
    datasource: trimmed(b.datasource),
    fields: cleanFields(b.fields ?? []),
    queries,
    thresholds,
    unit: unit === 'none' || unit === 'short' ? null : unit,
    range: range === null ? null : cleanRange(range),
    refresh: refresh === null ? null : cleanRefresh(refresh),
    min: b.min !== null && b.min !== undefined && Number.isFinite(b.min) ? b.min : null,
    max: b.max !== null && b.max !== undefined && Number.isFinite(b.max) ? b.max : null,
    decimals: b.decimals === null || b.decimals === undefined ? null : Math.min(10, b.decimals),
    reduce,
  };
}

/** A page imported from a dashboard, before the page it updates (if any) is known: as `grafana::import`. */
export function importDashboard(
  text: string,
  sources: DataSource[],
  previous: PageDoc | null,
  chosen: Record<string, string>,
): Omit<GrafanaImport, 'yaml'> {
  let value: unknown;
  try {
    value = JSON.parse(text.trim());
  } catch (e) {
    throw new Error(`This is not JSON: ${e instanceof Error ? e.message : String(e)}.`);
  }
  // Grafana 13's export (a V2 resource) or a V1 resource: the classic dashboard it stands for.
  const root = classicOf(value) ?? obj(value);
  const dashboard = isObj(root.dashboard) ? root.dashboard : root;
  if (dashboard.panels === undefined && dashboard.rows === undefined)
    throw new Error('This is not a Grafana dashboard: it has no panels.');
  const title = chars(trimmed(str(dashboard.title)) ?? 'Grafana dashboard', 80);
  const inputs = new Map<string, [string, string]>();
  for (const raw of list(or(root.__inputs, () => dashboard.__inputs))) {
    const i = obj(raw);
    const name = str(i.name);
    const plugin = str(i.pluginId);
    if (name !== null && plugin !== null) inputs.set(name, [plugin, str(i.label) ?? name]);
  }
  const dsVariables = new Map<string, [string, string | null]>();
  for (const raw of list(at(dashboard, '/templating/list'))) {
    const v = obj(raw);
    const name = str(v.name);
    if (str(v.type) !== 'datasource' || name === null) continue;
    const current = stringsOf(at(v, '/current/value'))[0] ?? null;
    dsVariables.set(name, [str(v.query) ?? '', current && !current.startsWith('$') ? current : null]);
  }
  const notes: string[] = [];
  const time = (key: string) => str(at(dashboard, `/time/${key}`)) ?? (key === 'to' ? 'now' : 'now-6h');
  const range = rangeOf(time('from'), time('to'));
  if (range === null)
    notes.push(
      `The dashboard's time range (${time('from')} to ${time('to')}) is not a window back from now: the page shows the last ${DEFAULT_RANGE}.`,
    );
  let refresh: string | null = null;
  const r = str(dashboard.refresh);
  if (r !== null) {
    try {
      refresh = cleanRefresh(r);
    } catch {
      refresh = null;
    }
  }
  const context: Context = {
    sources: { inputs, variables: dsVariables },
    map: new Mapper(sources, previous, chosen),
    columns: 6,
    notes,
  };
  const panels = panelsInOrder(dashboard);
  context.columns = gridOf(panels);
  let blocks: ProfileBlock[] = [];
  for (const panel of panels) {
    if (blocks.length === MAX_BLOCKS) {
      context.notes.push(
        `A page holds ${MAX_BLOCKS} blocks: the dashboard's last ${panels.length - MAX_BLOCKS} panels are left out.`,
      );
      break;
    }
    blocks.push(blockOf(context, panel, blocks.length + 1));
  }
  const variables = readVariables(dashboard, context.sources, context.map, context.notes);
  const map = context.map;
  for (const ds of map.list.filter((d) => !d.source)) {
    const n = map.uses[ds.uid] ?? 0;
    const name = ds.name ?? ds.uid;
    const kind = ds.type ? typeLabel(ds.type) : 'data source';
    notes.push(
      `${n} ${n === 1 ? 'panel reads' : 'panels read'} ${name} (${kind}), which no source of the project reads yet: map it, or add a source.`,
    );
  }
  const uid = str(dashboard.uid);
  // `pages::clean_monitoring`: the page's map trimmed, each data source once.
  const seen: string[] = [];
  const datasources = map.list
    .map((d) => ({
      ...d,
      uid: d.uid.trim(),
      type: trimmed(d.type),
      name: trimmed(d.name),
      source: trimmed(d.source),
      grafanaUid: trimmed(d.grafanaUid),
    }))
    .filter((d) => {
      const fresh = d.uid !== '' && !seen.includes(d.uid);
      seen.push(d.uid);
      return fresh;
    });
  blocks = blocks.map((b) => cleanBlock(b, context.columns));
  const doc: PageDoc & { origin: 'user'; template: null; created: number } = {
    title,
    origin: 'user',
    template: null,
    columns: context.columns,
    created: 0,
    range: range && range !== DEFAULT_RANGE ? cleanRange(range) : null,
    refresh,
    grafana: uid ? { uid, version: uint(dashboard.version) } : null,
    datasources,
    variables,
    blocks,
  };
  return { doc, panels: panels.length, notes, uses: map.uses };
}

/**
 * The preview of an import, as `grafana_preview` gives it: mapped as `mapping` says, and the page it would update
 * (the one made from the same dashboard before), whose map it keeps.
 */
export function previewImport(
  text: string,
  sources: DataSource[],
  mapping: Record<string, string>,
  pages: ProjectPage[],
): Omit<GrafanaImport, 'yaml'> {
  const first = importDashboard(text, sources, null, mapping);
  const uid = first.doc.grafana?.uid;
  const before = uid ? pages.find((p) => p.grafana?.uid === uid) : undefined;
  if (!before) return first;
  return { ...importDashboard(text, sources, before, mapping), update: { slug: before.slug, title: before.title } };
}

/** Rust's serde output and this module's compared as data: unset values (null, false, empty lists) left out. */
export function normalized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalized);
  if (isObj(value)) {
    const out: Json = {};
    for (const [k, v] of Object.entries(value)) {
      const n = normalized(v);
      if (n === null || n === undefined || n === false) continue;
      if (Array.isArray(n) && n.length === 0) continue;
      if (isObj(n) && Object.keys(n).length === 0) continue;
      out[k] = n;
    }
    return out;
  }
  return value;
}

/**
 * The Grafana data source each entry of the map read through a Grafana source goes to, when the dashboard only names
 * an input, a variable or its default: the one of the same type (the default first), else Grafana's default. As
 * `grafana::pick_grafana_uids`; `listOf` gives a Grafana source's data sources (null for another source).
 */
export function pickGrafanaUids<D extends Pick<PageDoc, 'datasources'>>(
  doc: D,
  sources: DataSource[],
  listOf: (sourceId: string) => GrafanaDatasource[] | null,
): D {
  const datasources = (doc.datasources ?? []).map((ds) => {
    const list = ds.source ? listOf(ds.source) : null;
    if (!list || !sources.some((s) => s.id === ds.source && s.type === 'grafana')) return ds;
    const named = ds.grafanaUid ?? ds.uid;
    const found = list.find((g) => g.uid === named || g.name === named);
    if (found) return { ...ds, grafanaUid: found.uid === ds.uid ? null : found.uid };
    const same = (g: GrafanaDatasource) => !ds.type || g.type === ds.type;
    const pick = list.filter(same).find((g) => g.isDefault) ?? list.find(same) ?? list.find((g) => g.isDefault);
    return { ...ds, grafanaUid: pick?.uid ?? null };
  });
  return { ...doc, datasources };
}
