import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { asYaml, sampleGrafanaImport, sampleMetrics } from './sampleMetrics';

const CHECKOUT = readFileSync(
  new URL('../../src-tauri/fixtures/grafana/checkout-service.json', import.meta.url),
  'utf8',
);

describe('the demo’s monitoring', () => {
  it('imports the Grafana fixture as grafana.rs does, in outline', () => {
    const imported = sampleGrafanaImport(CHECKOUT, true);
    expect(imported.doc.title).toBe('Checkout service');
    expect(imported.panels).toBe(14);
    const rps = imported.doc.blocks.find((b) => b.title === 'Requests / s');
    expect(rps?.kind).toBe('metricStat');
    expect([rps?.w, rps?.h]).toEqual([2, 1]);
    expect(rps?.queries?.[0]?.expr).toContain('namespace=~"(checkout|payments)"');
    expect(imported.doc.blocks.find((b) => b.title === 'Latency distribution')?.kind).toBe('note');
    expect(imported.notes.some((n) => n.includes('$region'))).toBe(true);
    expect(() => sampleGrafanaImport('{"title":"x"}', true)).toThrow(/no panels/);
  });

  it('writes a page as YAML', () => {
    const yaml = asYaml(sampleGrafanaImport(CHECKOUT, true).doc);
    expect(yaml).toContain('\n- id: b2\n  kind: metricStat\n');
    expect(yaml).toContain('title: Requests / s');
    expect(yaml).toContain("legend: '{{status}}'");
    expect(yaml).toContain('expr: |-');
    expect(yaml).not.toContain('hidden');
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
});
