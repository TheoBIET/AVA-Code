import { describe, expect, it } from 'vitest';

import type { PageVariable } from './api';
import { ALL, customOptions, displayValue, effectiveVariables, fillText, toggleValue, usedBy } from './pageVariables';

const variable = (patch: Partial<PageVariable>): PageVariable => ({
  name: 'x',
  type: 'custom',
  multi: false,
  includeAll: false,
  current: [],
  options: [],
  hide: false,
  ...patch,
});

const collection = variable({
  name: 'collection',
  type: 'query',
  datasource: 'P18',
  query: 'SELECT id FROM pgstac.collections',
  multi: true,
  includeAll: true,
  current: ['S2_MSIL1C', 'S1_GRD'],
});
const month = variable({ name: 'month', query: 'all,2026-12,2026-11', current: ['all'] });
const stuck = variable({ name: 'stuck_minutes', type: 'textbox', query: '30' });

describe('page variables', () => {
  it('reads custom lists', () => {
    expect(customOptions('a, b\\,c , Text : v')).toEqual([
      { text: 'a', value: 'a' },
      { text: 'b,c', value: 'b,c' },
      { text: 'Text', value: 'v' },
    ]);
  });

  it('runs with the picked values over the defaults', () => {
    const loaded = {
      collection: [
        { text: 'S2_MSIL1C', value: 'S2_MSIL1C' },
        { text: 'S1_GRD', value: 'S1_GRD' },
      ],
    };
    const [c, m, s] = effectiveVariables([collection, month, stuck], { month: ['2026-11'] }, loaded);
    expect(c?.options).toHaveLength(2);
    expect(c?.current).toEqual(['S2_MSIL1C', 'S1_GRD']);
    expect(m?.current).toEqual(['2026-11']);
    expect(m?.options.map((o) => o.value)).toEqual(['all', '2026-12', '2026-11']);
    expect(s?.current).toEqual(['30']);
  });

  it('knows which blocks use which variables', () => {
    const chained = variable({ name: 'platform', type: 'query', query: 'SELECT p FROM x WHERE c IN ($collection)' });
    const block = { queries: [{ expr: 'SELECT * FROM t WHERE p = ${platform:sqlstring} AND $__timeFilter(t)' }] };
    expect(usedBy(block, [collection, chained, month])).toEqual(['collection', 'platform']);
    expect(usedBy({ queries: [{ expr: 'SELECT 1' }] }, [collection])).toEqual([]);
  });

  it('shows and toggles values', () => {
    const c = { ...collection, options: [{ text: 'Sentinel-2', value: 'S2_MSIL1C' }] };
    expect(displayValue(c)).toBe('Sentinel-2, S1_GRD');
    expect(displayValue({ ...c, current: [ALL] })).toBe('All');
    expect(fillText('Items in $collection', [c])).toBe('Items in Sentinel-2, S1_GRD');
    expect(toggleValue(c, 'S1_GRD')).toEqual(['S2_MSIL1C']);
    expect(toggleValue({ ...c, current: ['S1_GRD'] }, 'S1_GRD')).toEqual([ALL]);
    expect(toggleValue({ ...c, current: [ALL] }, 'S1_GRD')).toEqual(['S1_GRD']);
    expect(toggleValue(month, '2026-12')).toEqual(['2026-12']);
  });
});
