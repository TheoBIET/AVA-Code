import { describe, expect, it } from 'vitest';

import type { MetricSeries } from './api';
import {
  formatValue,
  gaugeShare,
  labelColumns,
  parseDuration,
  rangeLabel,
  reduceSeries,
  thresholdColor,
  unfilledVariables,
} from './metrics';

const series = (values: (number | null)[], labels: Record<string, string> = {}): MetricSeries => ({
  name: 'x',
  query: 0,
  labels,
  points: values.map((v, i) => [i * 1000, v]),
});

describe('monitoring blocks', () => {
  it('reads durations and windows', () => {
    expect(parseDuration('30s')).toBe(30);
    expect(parseDuration('6h')).toBe(21_600);
    expect(parseDuration('1h30m')).toBe(5400);
    expect(parseDuration('7d')).toBe(604_800);
    expect(parseDuration('soon')).toBeNull();
    expect(parseDuration('6')).toBeNull();
    expect(rangeLabel('6h')).toBe('Last 6 hours');
    expect(rangeLabel('24h')).toBe('Last day');
    expect(rangeLabel('15m')).toBe('Last 15 minutes');
  });

  it('writes values in Grafana’s units', () => {
    expect(formatValue(null, 'percent')).toBe('–');
    expect(formatValue(99.234, 'percent')).toBe('99.2%');
    expect(formatValue(0.0123, 'percentunit', 2)).toBe('1.23%');
    expect(formatValue(0.35, 's')).toBe('350 ms');
    expect(formatValue(1250, 'ms')).toBe('1.25 s');
    expect(formatValue(90, 's')).toBe('1.5 min');
    expect(formatValue(1536, 'bytes')).toBe('1.5 KiB');
    expect(formatValue(3_200_000_000, 'decbytes')).toBe('3.2 GB');
    expect(formatValue(12.44, 'reqps')).toBe('12.4 req/s');
    expect(formatValue(4200, 'reqps')).toBe('4.2K req/s');
    expect(formatValue(42, null)).toBe('42');
    expect(formatValue(0.5, 'suffix: pods')).toBe('0.5 pods');
    expect(formatValue(3, 'widgets')).toBe('3 widgets');
  });

  it('colours a value by its thresholds', () => {
    const steps = [
      { color: 'green' as const },
      { value: 0.01, color: 'orange' as const },
      { value: 0.05, color: 'red' as const },
    ];
    expect(thresholdColor(0.001, steps)).toBe('green');
    expect(thresholdColor(0.01, steps)).toBe('orange');
    expect(thresholdColor(0.2, steps)).toBe('red');
    expect(thresholdColor(null, steps)).toBeNull();
    expect(thresholdColor(1, [])).toBeNull();
  });

  it('sums a series up as a stat does', () => {
    const s = series([2, null, 4, 6, null]);
    expect(reduceSeries(s, null)).toBe(6);
    expect(reduceSeries(s, 'first')).toBe(2);
    expect(reduceSeries(s, 'mean')).toBe(4);
    expect(reduceSeries(s, 'max')).toBe(6);
    expect(reduceSeries(s, 'min')).toBe(2);
    expect(reduceSeries(s, 'sum')).toBe(12);
    expect(reduceSeries(series([null]), 'last')).toBeNull();
    expect(reduceSeries(undefined, 'last')).toBeNull();
  });

  it('lays out tables and gauges', () => {
    expect(
      labelColumns([series([1], { __name__: 'up', pod: 'a' }), series([1], { pod: 'b', namespace: 'checkout' })]),
    ).toEqual(['pod', 'namespace']);
    expect(gaugeShare(50, 0, 200)).toBe(0.25);
    expect(gaugeShare(150, null, null)).toBe(1);
    expect(gaugeShare(null)).toBe(0);
  });

  it('finds the variables a query still needs', () => {
    expect(unfilledVariables('rate(x{region="$region", pod=~"${pod:regex}"}[$__rate_interval]) [[job]]')).toEqual([
      'region',
      'pod',
      'job',
    ]);
    expect(unfilledVariables('up{job=~"api$"}')).toEqual([]);
    expect(unfilledVariables('label_replace(up, "host", "${1}", "instance", "(.*):.*")')).toEqual([]);
  });
});
