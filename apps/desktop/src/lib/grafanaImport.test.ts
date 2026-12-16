import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type { DataSource, GrafanaDatasource, ProjectPage } from './api';
import { gridOf, importDashboard, normalized, pickGrafanaUids, previewImport } from './grafanaImport';

const fixture = (path: string) => readFileSync(new URL(`../../src-tauri/fixtures/${path}`, import.meta.url), 'utf8');

type Case = { name: string; fixture: string; sources: DataSource[]; chosen?: Record<string, string> };
const cases: Case[] = JSON.parse(fixture('grafana/import-cases.json'));
const expected: Record<string, unknown> = JSON.parse(fixture('grafana/imports.expected.json'));

describe('a Grafana dashboard imported in the browser', () => {
  it('has an answer of grafana.rs for each case', () => {
    expect(Object.keys(expected).sort()).toEqual(cases.map((c) => c.name).sort());
  });

  for (const c of cases) {
    it(`imports ${c.name} as grafana.rs does`, () => {
      const imported = importDashboard(fixture(c.fixture), c.sources, null, c.chosen ?? {});
      expect(normalized(JSON.parse(JSON.stringify(imported)))).toEqual(expected[c.name]);
    });
  }

  it('lays four equal stats out evenly, on a grid fine enough for every panel', () => {
    const panel = (x: number, w: number) => ({ type: 'stat', gridPos: { x, y: 0, w, h: 4 } });
    expect(gridOf([panel(0, 12), panel(12, 12)])).toBe(6);
    expect(gridOf([panel(0, 6), panel(6, 6), panel(12, 6), panel(18, 6)])).toBe(12);
    expect(gridOf([panel(0, 8), panel(8, 8), panel(16, 8)])).toBe(6);
    expect(gridOf([panel(0, 2), panel(2, 22)])).toBe(12);
    expect(gridOf([panel(0, 5), panel(5, 19)])).toBe(24);
    const archive = importDashboard(fixture('grafana/archive-operations.json'), [], null, {});
    expect(archive.doc.columns).toBe(12);
    const stats = archive.doc.blocks.filter((b) => b.kind === 'metricStat').slice(0, 4);
    expect(stats.map((b) => b.w)).toEqual([3, 3, 3, 3]);
  });

  it('updates the page made from the same dashboard, keeping its map', () => {
    const db: DataSource = {
      id: 'archive-db',
      name: 'Archive DB',
      type: 'postgres',
      host: 'db',
      port: 5432,
      database: 'archive',
      user: 'ro',
      sslmode: 'require',
      secretSaved: true,
    };
    const grafana: DataSource = {
      id: 'grafana',
      name: 'Grafana',
      type: 'grafana',
      url: 'https://g',
      secretSaved: true,
    };
    const text = fixture('grafana/archive-operations.json');
    const first = importDashboard(text, [grafana, db], null, { P1809F7CD0C75ACF3: 'archive-db' });
    const page: ProjectPage = { ...first.doc, slug: 'ops', origin: 'user', template: null, created: 0, file: null };
    const again = previewImport(text, [grafana, db], {}, [page]);
    expect(again.update).toEqual({ slug: 'ops', title: 'Archive operations' });
    expect(again.doc.datasources?.[0]?.source).toBe('archive-db');
  });

  it('picks the Grafana data source an entry goes to', () => {
    const grafana: DataSource = {
      id: 'grafana',
      name: 'Grafana',
      type: 'grafana',
      url: 'https://g',
      secretSaved: true,
    };
    const list: GrafanaDatasource[] = [
      { uid: 'loki1', name: 'Loki', type: 'loki', isDefault: true },
      { uid: 'prom1', name: 'Prometheus', type: 'prometheus', isDefault: false },
    ];
    const doc = importDashboard(fixture('grafana/checkout-service.json'), [grafana], null, {}).doc;
    const picked = pickGrafanaUids(
      { datasources: doc.datasources?.map((d) => ({ ...d, grafanaUid: null })) },
      [grafana],
      () => list,
    );
    expect(picked.datasources?.[0]?.grafanaUid).toBe('prom1');
  });
});
