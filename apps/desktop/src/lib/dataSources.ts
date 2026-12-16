import type { DataSource, DataSourceKind, PageDoc, PageSource, Project, RunQuery } from './api';

/**
 * A project's data sources (`datasources.rs`) as the pages see them: what each kind is, which source a block's query
 * runs on (through the page's map of a Grafana dashboard's data sources), and why one can't. Free of React.
 */

export const SOURCE_KINDS: { type: DataSourceKind['type']; label: string; about: string }[] = [
  {
    type: 'postgres',
    label: 'PostgreSQL',
    about: 'A database read directly, in read-only transactions: SQL with Grafana’s macros.',
  },
  {
    type: 'grafana',
    label: 'Grafana',
    about: 'Your Grafana, with a service account’s token: every data source it has, as its panels read them.',
  },
  {
    type: 'prometheus',
    label: 'Prometheus',
    about: 'A Prometheus-compatible API: Prometheus, Thanos, Mimir, VictoriaMetrics, Grafana Cloud.',
  },
];

export const kindLabel = (type: DataSourceKind['type']) => SOURCE_KINDS.find((k) => k.type === type)?.label ?? type;

/** Where a source is, in a line: its address, or its database. */
export function sourceAddress(source: DataSourceKind): string {
  if (source.type === 'postgres') return `${source.user}@${source.host}:${source.port}/${source.database}`;
  return source.url;
}

export const speaksPromql = (type: string) =>
  ['prometheus', 'victoria', 'mimir', 'cortex', 'thanos'].some((k) => type.includes(k));
export const speaksPostgres = (type: string) =>
  type === 'postgres' || type.includes('postgresql') || type.includes('timescale');
export const speaksSql = (type: string) =>
  speaksPostgres(type) ||
  ['mysql', 'mssql', 'sqlite', 'clickhouse', 'bigquery', 'snowflake', 'athena', 'redshift', 'trino'].some((k) =>
    type.includes(k),
  );

/** What a Grafana data source type is called: `grafana-postgresql-datasource` → PostgreSQL. */
export function typeLabel(type: string | null | undefined): string {
  if (!type) return 'data source';
  const known: [string, string][] = [
    ['postgres', 'PostgreSQL'],
    ['mysql', 'MySQL'],
    ['mssql', 'SQL Server'],
    ['prometheus', 'Prometheus'],
    ['loki', 'Loki'],
    ['elasticsearch', 'Elasticsearch'],
    ['influx', 'InfluxDB'],
    ['clickhouse', 'ClickHouse'],
    ['tempo', 'Tempo'],
    ['graphite', 'Graphite'],
    ['cloudwatch', 'CloudWatch'],
  ];
  return known.find(([k]) => type.includes(k))?.[1] ?? type;
}

/** The kind of source that runs queries written for a Grafana data source of `type` directly, if any. */
export function directKind(type: string | null | undefined): DataSourceKind['type'] | null {
  if (!type) return null;
  if (speaksPostgres(type)) return 'postgres';
  if (speaksPromql(type)) return 'prometheus';
  return null;
}

/** Whether a source runs queries written for a data source of `type`. */
export function canRun(source: DataSource, type: string | null | undefined): boolean {
  if (source.type === 'grafana' || !type) return true;
  if (source.type === 'prometheus') return speaksPromql(type);
  return speaksPostgres(type);
}

/** A page's data source names a real one of Grafana's, not an input, a variable or the dashboard's default. */
export const isRealUid = (uid: string) => !uid.startsWith('$') && uid !== 'default' && !uid.startsWith('default:');

/** Where a query runs, or why it can't: no source at all, its data source not mapped, its source gone, a source of
 * the wrong kind, or a Grafana source that does not know which of its data sources to ask. */
export type Resolution =
  | { ok: true; run: Pick<RunQuery, 'source' | 'grafana' | 'dsType'>; source: DataSource }
  | {
      ok: false;
      reason: 'noSources' | 'unmapped' | 'missing' | 'cannotRun' | 'pickGrafana';
      text: string;
      entry: PageSource | null;
    };

/** The source a block's (or a query's, or a variable's) `ref` reads: an entry of the page's map, a project's source
 * by id, or the project's first source when it says none. */
export function resolveSource(
  project: Pick<Project, 'sources'>,
  page: Pick<PageDoc, 'datasources'> | null,
  ref: string | null | undefined,
): Resolution {
  const sources = project.sources ?? [];
  const entry = ref ? (page?.datasources?.find((d) => d.uid === ref) ?? null) : null;
  if (!entry) {
    const direct = ref ? sources.find((s) => s.id === ref) : sources[0];
    if (direct) return { ok: true, run: { source: direct.id }, source: direct };
    if (sources.length === 0)
      return { ok: false, reason: 'noSources', text: 'No data source yet: add one to read this block.', entry: null };
    return {
      ok: false,
      reason: 'unmapped',
      text: `“${ref}” is none of the project’s data sources: map it to one.`,
      entry: { uid: ref ?? '' },
    };
  }
  const label = `${entry.name ?? entry.uid} (${typeLabel(entry.type)})`;
  if (!entry.source) {
    const hint = sources.length === 0 ? 'add a source' : 'map it to one of the project’s sources, or add one';
    return { ok: false, reason: 'unmapped', text: `Reads ${label}, which no source reads yet: ${hint}.`, entry };
  }
  const source = sources.find((s) => s.id === entry.source);
  if (!source)
    return {
      ok: false,
      reason: 'missing',
      text: `Reads ${label} through “${entry.source}”, a source the project no longer has: map it again.`,
      entry,
    };
  if (!canRun(source, entry.type))
    return {
      ok: false,
      reason: 'cannotRun',
      text: `${source.name} is a ${typeLabel(source.type)} source: it can’t run ${label}’s queries. Map it to another source.`,
      entry,
    };
  if (source.type === 'grafana') {
    const uid = entry.grafanaUid ?? (isRealUid(entry.uid) ? entry.uid : null);
    if (!uid)
      return {
        ok: false,
        reason: 'pickGrafana',
        text: `Pick which of ${source.name}’s data sources ${label} is.`,
        entry,
      };
    return {
      ok: true,
      run: { source: source.id, grafana: { uid, type: entry.type ?? null }, dsType: entry.type ?? null },
      source,
    };
  }
  return { ok: true, run: { source: source.id, dsType: entry.type ?? null }, source };
}
