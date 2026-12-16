import { describe, expect, it } from 'vitest';

import type { DataSource } from './api';
import { canRun, resolveSource, sourceAddress, typeLabel } from './dataSources';

const pg: DataSource = {
  id: 'archive-db',
  name: 'Archive DB',
  type: 'postgres',
  host: 'db.example.com',
  port: 5432,
  database: 'archive',
  user: 'grafana_ro',
  sslmode: 'require',
  secretSaved: true,
};
const prom: DataSource = {
  id: 'prometheus',
  name: 'Prometheus',
  type: 'prometheus',
  url: 'https://p',
  auth: 'none',
  secretSaved: false,
};
const grafana: DataSource = { id: 'grafana', name: 'Grafana', type: 'grafana', url: 'https://g', secretSaved: true };
const PG = 'grafana-postgresql-datasource';

describe('data sources', () => {
  it('runs a block on the page’s map, a source by id, or the first source', () => {
    const page = { datasources: [{ uid: 'P18', type: PG, name: 'archive', source: 'archive-db' }] };
    const mapped = resolveSource({ sources: [prom, pg] }, page, 'P18');
    expect(mapped.ok && mapped.run).toEqual({ source: 'archive-db', dsType: PG });
    const direct = resolveSource({ sources: [prom, pg] }, null, 'archive-db');
    expect(direct.ok && direct.source.id).toBe('archive-db');
    const first = resolveSource({ sources: [prom, pg] }, null, null);
    expect(first.ok && first.source.id).toBe('prometheus');
  });

  it('says why a block can’t run', () => {
    expect(resolveSource({ sources: [] }, null, null)).toMatchObject({ ok: false, reason: 'noSources' });
    const unmapped = resolveSource({ sources: [prom] }, { datasources: [{ uid: 'P18', type: PG }] }, 'P18');
    expect(unmapped).toMatchObject({ ok: false, reason: 'unmapped' });
    expect(!unmapped.ok && unmapped.text).toContain('PostgreSQL');
    const wrong = resolveSource(
      { sources: [prom] },
      { datasources: [{ uid: 'P18', type: PG, source: 'prometheus' }] },
      'P18',
    );
    expect(wrong).toMatchObject({ ok: false, reason: 'cannotRun' });
    const gone = resolveSource({ sources: [prom] }, { datasources: [{ uid: 'P18', type: PG, source: 'old' }] }, 'P18');
    expect(gone).toMatchObject({ ok: false, reason: 'missing' });
  });

  it('asks a Grafana source the data source the dashboard names, or the one picked', () => {
    const real = resolveSource(
      { sources: [grafana] },
      { datasources: [{ uid: 'P18', type: PG, source: 'grafana' }] },
      'P18',
    );
    expect(real.ok && real.run.grafana).toEqual({ uid: 'P18', type: PG });
    const input = { datasources: [{ uid: '${DS_PG}', type: PG, source: 'grafana' }] };
    expect(resolveSource({ sources: [grafana] }, input, '${DS_PG}')).toMatchObject({
      ok: false,
      reason: 'pickGrafana',
    });
    const picked = { datasources: [{ uid: '${DS_PG}', type: PG, source: 'grafana', grafanaUid: 'pg1' }] };
    const ok = resolveSource({ sources: [grafana] }, picked, '${DS_PG}');
    expect(ok.ok && ok.run.grafana?.uid).toBe('pg1');
  });

  it('names kinds and addresses', () => {
    expect(canRun(pg, PG)).toBe(true);
    expect(canRun(pg, 'loki')).toBe(false);
    expect(canRun(grafana, 'loki')).toBe(true);
    expect(typeLabel(PG)).toBe('PostgreSQL');
    expect(sourceAddress(pg)).toBe('grafana_ro@db.example.com:5432/archive');
  });
});
