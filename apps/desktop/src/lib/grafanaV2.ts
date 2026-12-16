/**
 * Grafana's dashboards as resources (Grafana 12 and 13: `apiVersion: dashboard.grafana.app/…`) as the classic JSON the
 * import reads: `grafana_v2.rs` line for line, for the browser preview. Grafana 13's Export › Export as JSON gives the
 * V2 resource by default: panels are `elements` placed by a `layout` (a grid, rows, tabs, an auto grid), queries
 * `DataQuery` kinds, variables `QueryVariable`… A V0 or V1 resource holds the classic dashboard in `spec`.
 */

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown, key: string) => (isObj(v) ? str(v[key]) : null);

/** Grafana's grid is 24 columns wide; an auto grid's panels are 9 of its cells high. */
const COLUMNS = 24;
const AUTO_HEIGHT = 9;

/** The classic dashboard a resource holds or stands for; `null` when `value` is not a dashboard resource. */
export function classicOf(value: unknown): Json | null {
  if (!isObj(value) || !str(value.apiVersion)?.startsWith('dashboard.grafana.app/')) return null;
  const spec = value.spec;
  if (!isObj(spec)) return null;
  const out: Json = 'elements' in spec || 'layout' in spec ? fromV2(spec) : { ...spec };
  // A resource's name is the dashboard's uid: what a page made from it is found by on the next import.
  const name = isObj(value.metadata) ? str(value.metadata.name) : null;
  if (name !== null && !('uid' in out)) out.uid = name;
  return out;
}

function fromV2(spec: Json): Json {
  const elements = isObj(spec.elements) ? spec.elements : null;
  const panels: Json[] = [];
  if (spec.layout !== undefined) layOut(spec.layout, elements, 0, panels);
  const variables = list(spec.variables)
    .map(variable)
    .filter((v): v is Json => v !== null);
  const time = spec.timeSettings;
  const out: Json = {
    title: spec.title ?? null,
    panels,
    templating: { list: variables },
  };
  const from = text(time, 'from');
  if (from !== null) out.time = { from, to: text(time, 'to') ?? 'now' };
  const refresh = text(time, 'autoRefresh');
  if (refresh) out.refresh = refresh;
  return out;
}

/** A layout's panels put in `out` from Grafana's row `top` down; gives the row under its last panel. */
function layOut(layout: unknown, elements: Json | null, top: number, out: Json[]): number {
  const spec = isObj(layout) ? layout.spec : undefined;
  const items = (key: string) => (isObj(spec) ? list(spec[key]) : []);
  let bottom = top;
  const kind = text(layout, 'kind') ?? '';
  if (kind === 'GridLayout') {
    for (const raw of items('items')) {
      const item = isObj(raw) ? raw.spec : undefined;
      if (!isObj(item)) continue;
      const n = (key: string, fallback: number) => num(item[key]) ?? fallback;
      const [x, y, w, h] = [n('x', 0), top + n('y', 0), n('width', 12), n('height', 8)];
      const panel = panelOf(item.element, elements, x, y, w, h);
      if (panel) out.push(panel);
      bottom = Math.max(bottom, y + h);
    }
  } else if (kind === 'AutoGridLayout') {
    const wanted = isObj(spec) ? num(spec.maxColumnCount) : null;
    const columns = Math.min(wanted !== null && wanted >= 1 ? wanted : 3, COLUMNS);
    const w = Math.floor(COLUMNS / columns);
    items('items').forEach((raw, i) => {
      const [x, y] = [(i % columns) * w, top + Math.floor(i / columns) * AUTO_HEIGHT];
      const element = isObj(raw) && isObj(raw.spec) ? raw.spec.element : undefined;
      const panel = panelOf(element, elements, x, y, w, AUTO_HEIGHT);
      if (panel) out.push(panel);
      bottom = Math.max(bottom, y + AUTO_HEIGHT);
    });
  } else if (kind === 'RowsLayout' || kind === 'TabsLayout') {
    // Rows and tabs: a row heading, its panels under it (a collapsed row's inside it, as Grafana keeps them).
    for (const raw of items(kind === 'RowsLayout' ? 'rows' : 'tabs')) {
      const row = isObj(raw) ? raw.spec : undefined;
      if (!isObj(row)) continue;
      const collapsed = row.collapse === true;
      const hidden = row.hideHeader === true;
      const heading: Json = {
        type: 'row',
        title: str(row.title) ?? '',
        collapsed,
        gridPos: { x: 0, y: bottom, w: COLUMNS, h: 1 },
      };
      const start = hidden ? bottom : bottom + 1;
      const inside: Json[] = [];
      const end = row.layout === undefined ? start : layOut(row.layout, elements, start, inside);
      if (hidden) {
        out.push(...inside);
        bottom = end;
      } else if (collapsed) {
        heading.panels = inside;
        out.push(heading);
        bottom = start;
      } else {
        out.push(heading, ...inside);
        bottom = end;
      }
    }
  }
  return bottom;
}

/** The classic `datasource` of a V2 query: its plugin (`group`) and the data source's uid (`datasource.name`). */
function datasourceOf(query: unknown): Json | null {
  if (!isObj(query)) return null;
  const kind = str(query.group) ?? (str(query.kind) !== 'DataQuery' ? str(query.kind) : null);
  const uid = text(query.datasource, 'name');
  if (uid === '-- Grafana --' || uid === 'grafana' || (kind === 'grafana' && uid === null))
    return { type: 'datasource', uid: 'grafana' };
  if (uid === '-- Dashboard --' || uid === '-- Mixed --') return { type: 'datasource', uid };
  if (kind !== null && uid !== null) return { type: kind, uid };
  if (uid !== null) return { uid };
  if (kind !== null) return { type: kind };
  return null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The element a layout item points at, as a classic panel at that place. */
function panelOf(reference: unknown, elements: Json | null, x: number, y: number, w: number, h: number): Json | null {
  const name = text(reference, 'name');
  const element = name !== null && elements ? elements[name] : undefined;
  if (!isObj(element) || !isObj(element.spec)) return null;
  const spec = element.spec;
  const panel: Json = {};
  for (const key of ['id', 'title', 'description', 'links', 'transparent'])
    if (spec[key] !== undefined) panel[key] = spec[key];
  panel.gridPos = { x, y, w, h };
  if (element.kind === 'LibraryPanel') {
    panel.libraryPanel = spec.libraryPanel ?? {};
    return panel;
  }
  const viz = spec.vizConfig;
  panel.type = text(viz, 'group') ?? (text(viz, 'kind') !== 'VizConfig' ? text(viz, 'kind') : null) ?? 'timeseries';
  const vizSpec = isObj(viz) ? viz.spec : undefined;
  for (const key of ['options', 'fieldConfig'])
    if (isObj(vizSpec) && vizSpec[key] !== undefined) panel[key] = vizSpec[key];
  const data = isObj(spec.data) ? spec.data.spec : undefined;
  const targets: Json[] = [];
  const sources: unknown[] = [];
  for (const raw of isObj(data) ? list(data.queries) : []) {
    const q = isObj(raw) ? raw.spec : undefined;
    if (!isObj(q)) continue;
    const query = q.query;
    const target: Json = isObj(query) && isObj(query.spec) ? { ...query.spec } : {};
    if (q.refId !== undefined) target.refId = q.refId;
    if (q.hidden === true) target.hide = true;
    // Grafana 12.0's V2 (v2alpha1) kept the data source beside the query.
    const source = datasourceOf(query) ?? q.datasource;
    if (source !== undefined) {
      if (!sources.some((s) => same(s, source))) sources.push(source);
      target.datasource = source;
    }
    targets.push(target);
  }
  if (sources.length === 1) panel.datasource = sources[0];
  else if (sources.length > 1) panel.datasource = { type: 'datasource', uid: '-- Mixed --' };
  panel.targets = targets;
  panel.transformations = (isObj(data) ? list(data.transformations) : []).flatMap((t) => {
    const tSpec = isObj(t) ? t.spec : undefined;
    const id = text(t, 'group') ?? text(tSpec, 'id') ?? (text(t, 'kind') !== 'Transformation' ? text(t, 'kind') : null);
    if (id === null) return [];
    const out: Json = {
      id,
      options: isObj(tSpec) && tSpec.options !== undefined ? tSpec.options : {},
    };
    if (isObj(tSpec) && tSpec.disabled === true) out.disabled = true;
    return [out];
  });
  const options = isObj(data) ? data.queryOptions : undefined;
  if (isObj(options))
    for (const key of ['timeFrom', 'timeShift', 'interval', 'maxDataPoints', 'hideTimeOverride'])
      if (options[key] !== undefined) panel[key] = options[key];
  return panel;
}

const KINDS: Record<string, string> = {
  QueryVariable: 'query',
  CustomVariable: 'custom',
  TextVariable: 'textbox',
  ConstantVariable: 'constant',
  IntervalVariable: 'interval',
  DatasourceVariable: 'datasource',
  AdhocVariable: 'adhoc',
  GroupByVariable: 'groupby',
};

/** A V2 variable (`QueryVariable`, `CustomVariable`…) as a classic one (`query`, `custom`…). */
function variable(raw: unknown): Json | null {
  if (!isObj(raw)) return null;
  const kind = str(raw.kind);
  if (kind === null || !isObj(raw.spec)) return null;
  const out: Json = { ...raw.spec };
  const classic = KINDS[kind];
  if (classic === undefined)
    return {
      name: out.name ?? null,
      type: kind.replace(/Variable$/, '').toLowerCase(),
    };
  out.type = classic;
  const HIDE: Record<string, number> = { hideLabel: 1, hideVariable: 2 };
  out.hide = HIDE[str(out.hide) ?? ''] ?? 0;
  if (classic === 'query' && out.query !== undefined) {
    const query = out.query;
    const source = datasourceOf(query);
    if (source) out.datasource = source;
    const spec = isObj(query) && query.spec !== undefined ? query.spec : null;
    out.query = isObj(spec) && typeof spec.__legacyStringValue === 'string' ? spec.__legacyStringValue : spec;
  }
  if (classic === 'datasource' && out.pluginId !== undefined) out.query = out.pluginId;
  return out;
}
