import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type { DataSource } from './api';
import { asYaml, sampleGrafanaImport, sampleMetrics } from './sampleMetrics';
import { columnsOf, sampleSql } from './sampleSql';

const CHECKOUT = readFileSync(
  new URL('../../src-tauri/fixtures/grafana/checkout-service.json', import.meta.url),
  'utf8',
);
const ARCHIVE = readFileSync(
  new URL('../../src-tauri/fixtures/grafana/archive-operations.json', import.meta.url),
  'utf8',
);
const ordersDb: DataSource = {
  id: 'orders-db',
  name: 'Orders DB',
  type: 'postgres',
  host: 'db',
  port: 5432,
  database: 'orders',
  user: 'ro',
  sslmode: 'require',
  secretSaved: true,
};
const prometheus: DataSource = {
  id: 'prometheus',
  name: 'Prometheus',
  type: 'prometheus',
  url: 'https://p',
  auth: 'none',
  secretSaved: false,
};

describe('the demo’s monitoring', () => {
  it('imports the Grafana fixture as grafana.rs does', () => {
    const imported = sampleGrafanaImport(CHECKOUT, [prometheus]);
    expect(imported.doc.title).toBe('Checkout service');
    expect(imported.panels).toBe(14);
    const rps = imported.doc.blocks.find((b) => b.title === 'Requests / s');
    expect(rps?.kind).toBe('metricStat');
    expect(imported.doc.columns).toBe(12);
    expect([rps?.w, rps?.h]).toEqual([3, 1]);
    expect(rps?.queries?.[0]?.expr).toContain('namespace=~"$namespace"');
    expect(imported.doc.blocks.find((b) => b.title === 'Latency distribution')?.kind).toBe('note');
    expect(imported.doc.variables?.map((v) => v.name)).toEqual(['cluster', 'namespace', 'pod', 'region']);
    expect(imported.doc.datasources?.[0]).toMatchObject({ uid: '${datasource}', source: 'prometheus' });
    expect(() => sampleGrafanaImport('{"title":"x"}')).toThrow(/no panels/);
  });

  it('maps a PostgreSQL dashboard and updates the page made from it', () => {
    const bare = sampleGrafanaImport(ARCHIVE, [prometheus]);
    expect(bare.doc.datasources?.[0]?.source).toBeNull();
    expect(bare.notes.some((n) => n.includes('13 panels read P1809F7CD0C75ACF3 (PostgreSQL)'))).toBe(true);
    const mapped = sampleGrafanaImport(ARCHIVE, [prometheus, ordersDb]);
    expect(mapped.doc.datasources?.[0]?.source).toBe('orders-db');
    const products = mapped.doc.blocks.find((b) => b.title === 'Products per 5 minutes');
    expect(products?.queries?.map((q) => q.refId)).toEqual(['A', 'B']);
    expect(products?.queries?.[0]).toMatchObject({ key: 'rawSql', format: 'time_series' });
    expect(mapped.doc.variables?.[0]).toMatchObject({ name: 'collection', multi: true, includeAll: true });
    const page = { ...mapped.doc, slug: 'ops', origin: 'user' as const, template: null, created: 0, file: null };
    expect(sampleGrafanaImport(ARCHIVE, [prometheus, ordersDb], {}, [page]).update).toEqual({
      slug: 'ops',
      title: 'Archive operations',
    });
  });

  it('writes a page as YAML', () => {
    const yaml = asYaml(sampleGrafanaImport(CHECKOUT).doc);
    expect(yaml).toContain('\n- id: b2\n  kind: metricStat\n');
    expect(yaml).toContain('title: Requests / s');
    expect(yaml).toContain("legend: '{{status}}'");
    expect(yaml).toContain('expr: |-');
    expect(yaml).not.toContain('hidden: false');
  });

  it('draws a series per group, one for a quantile', () => {
    const answer = sampleMetrics(
      [
        { expr: 'sum by (status) (rate(http_requests_total[5m]))', legend: '{{status}}' },
        { expr: 'histogram_quantile(0.99, sum by (le) (rate(x_bucket[5m])))', legend: 'p99' },
      ],
      '1h',
      false,
      60,
    );
    expect(answer.series.map((s) => s.name)).toEqual(['200', '304', '404', '500', 'p99']);
    expect(answer.series[0]?.points.length).toBe(61);
    expect(sampleMetrics([{ expr: 'up' }], null, true, 60).series[0]?.points).toHaveLength(1);
  });

  it('reads a SQL query’s select list', () => {
    const columns = columnsOf(
      `SELECT $__timeGroupAlias(created_at, '5m', 0), channel AS metric, count(*) AS orders,
         avg(amount_eur) AS "basket" FROM orders WHERE $__timeFilter(created_at) GROUP BY 1, 2`,
    );
    expect(columns.map((c) => [c.name, c.kind])).toEqual([
      ['time', 'time'],
      ['metric', 'string'],
      ['orders', 'number'],
      ['basket', 'number'],
    ]);
  });

  it('answers the archive’s SQL with months, missions, ratios and times', () => {
    const window = { from: 0, to: Date.UTC(2026, 11, 16), step: 60 };
    const monthly = sampleSql(
      {
        expr: `SELECT to_char(d.month, 'YYYY-MM') AS month, d.platform, sum(d.products) AS products
          FROM archive_monthly_collection d GROUP BY d.month, d.platform`,
        format: 'table',
      },
      0,
      window,
      true,
      () => null,
    ).tables[0];
    expect(monthly?.columns.map((c) => c.kind)).toEqual(['string', 'string', 'number']);
    expect(monthly?.rows[0]?.[0]).toBe('2026-12');
    expect(monthly?.rows[1]?.[0]).toBe('2026-11');
    expect(String(monthly?.rows[0]?.[1])).toMatch(/Sentinel|Landsat/);
    const conform = sampleSql(
      {
        expr: `WITH latest AS (SELECT DISTINCT ON (c.id) c.id, m.delta FROM collections c)
          SELECT count(*) FILTER (WHERE delta = 0) || ' / ' || count(*) AS conform FROM latest`,
      },
      0,
      window,
      false,
      () => null,
    ).tables[0];
    expect(String(conform?.rows[0]?.[0])).toMatch(/^\d+ \/ \d+$/);
    const stuck = columnsOf('SELECT j.id AS job, pc.name AS chain, j."startedAt" AS started FROM job j');
    expect(stuck.map((c) => c.kind)).toEqual(['number', 'string', 'time']);
  });

  it('answers SQL as series, values or rows', () => {
    const window = { from: 0, to: 3_600_000, step: 60 };
    const none = () => null;
    const long = sampleSql(
      { expr: "SELECT $__timeGroupAlias(created_at, '5m'), channel AS metric, count(*) AS value FROM orders" },
      0,
      window,
      false,
      (name) => (name === 'channel' ? ['web', 'ios'] : null),
    );
    expect(long.series.map((s) => s.name)).toEqual(['web', 'ios']);
    expect(long.series[0]?.points).toHaveLength(13);
    const stat = sampleSql({ expr: 'SELECT count(*) AS orders FROM orders' }, 0, window, false, none);
    expect(stat.series[0]?.points).toEqual([[3_600_000, expect.any(Number)]]);
    const rows = sampleSql(
      {
        expr: 'SELECT created_at AS "time", order_id, amount_eur FROM orders ORDER BY 1 DESC LIMIT 5',
        format: 'table',
      },
      0,
      window,
      true,
      none,
    );
    expect(rows.tables[0]?.rows).toHaveLength(5);
    expect(rows.tables[0]?.columns.map((c) => c.kind)).toEqual(['time', 'string', 'number']);
    const answer = sampleMetrics(
      [{ expr: 'SELECT count(*) AS orders FROM orders', source: 'orders-db' }],
      '1h',
      false,
      60,
      [ordersDb],
    );
    expect(answer.series[0]?.name).toBe('orders');
  });
});
