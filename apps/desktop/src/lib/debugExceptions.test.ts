import { describe, expect, it } from 'vitest';

import type { DebugAdapterStatus } from './api';
import { announcedFilters, describeException, exceptionGroups } from './debugExceptions';

const adapter = (id: DebugAdapterStatus['id'], name: string, filters: string[]): DebugAdapterStatus => ({
  id,
  name,
  installed: true,
  plan: { how: '', blocked: null },
  exceptionFilters: filters.map((filter) => ({ filter, label: filter, default: filter === 'uncaught' })),
});

describe('exceptionGroups', () => {
  const adapters = [adapter('node', 'js-debug', ['all', 'uncaught']), adapter('python', 'debugpy', ['raised'])];

  it('takes the defaults until the project chose', () => {
    const on = (saved: Record<string, string[]>) =>
      exceptionGroups(['node'], adapters, [], saved)[0]
        ?.filters.filter((f) => f.enabled)
        .map((f) => f.filter);
    expect(on({})).toEqual(['uncaught']);
    expect(on({ node: ['all'] })).toEqual(['all']);
    // Every one turned off is a choice too.
    expect(on({ node: [] })).toEqual([]);
  });

  it('prefers what a session announced, one group per adapter', () => {
    const capabilities = {
      exceptionBreakpointFilters: [{ filter: 'new', label: 'New', default: true }, { label: 'broken' }],
    };
    const groups = exceptionGroups(
      ['node', 'node', 'python'],
      adapters,
      [
        { adapter: 'node', capabilities: {} },
        { adapter: 'node', capabilities },
      ],
      {},
    );
    expect(groups.map((g) => [g.name, g.filters.map((f) => f.label)])).toEqual([
      ['js-debug', ['New']],
      ['debugpy', ['raised']],
    ]);
    expect(announcedFilters({ exceptionBreakpointFilters: 'no' })).toEqual([]);
  });
});

describe('describeException', () => {
  it('reads debugpy, which keeps them apart', () => {
    const info = {
      exceptionId: 'ValueError',
      description: 'total is -1',
      details: { typeName: 'ValueError', message: 'total is -1', stackTrace: '  File "app.py"' },
    };
    expect(describeException(info, {})).toEqual({ type: 'ValueError', message: 'total is -1' });
  });

  it('reads js-debug, which joins them', () => {
    expect(
      describeException(
        { exceptionId: 'RangeError', description: 'RangeError: total is -1\n    at check (app.js:2:24)' },
        {},
      ),
    ).toEqual({ type: 'RangeError', message: 'total is -1' });
    expect(describeException(null, { text: 'TypeError: x is undefined' })).toEqual({
      type: 'TypeError',
      message: 'x is undefined',
    });
  });

  it('says something without exceptionInfo', () => {
    expect(describeException(null, { description: 'Rust panic' })).toEqual({
      type: 'Exception',
      message: 'Rust panic',
    });
    expect(describeException(null, {})).toEqual({ type: 'Exception', message: '' });
  });
});
