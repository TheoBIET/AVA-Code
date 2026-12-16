import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { Diagnostic } from './diagnostics';
import type { Published } from './lspProblems';

vi.hoisted(() => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
  vi.stubGlobal('window', { addEventListener: () => {} });
  vi.stubGlobal('localStorage', { getItem: () => null });
});

vi.mock('./api', () => ({ api: {}, errorMessage: String }));

let lib: typeof import('./projectProblems');
beforeAll(async () => {
  lib = await import('./projectProblems');
});

const linted = (line: number, source: string, severity: Diagnostic['severity'] = 'error'): Diagnostic => ({
  line,
  column: 3,
  endLine: line,
  endColumn: 4,
  severity,
  message: `${source} at ${line}`,
  source,
});

const served = (path: string, language: string, open: boolean, problems: [number, number | string, number][]) =>
  ({
    path,
    language,
    open,
    list: problems.map(([line, code, severity]) => ({
      range: { start: { line: line - 1, character: 2 }, end: { line: line - 1, character: 3 } },
      severity,
      code,
      message: 'from the server',
      source: language === 'rust' ? 'rustc' : language,
    })),
  }) satisfies Published;

describe('mergeProblems', () => {
  const before = [
    { path: 'src/a.ts', diagnostics: [linted(2, 'oxlint eslint(no-undef)'), linted(5, 'typescript TS2322')] },
  ];

  it('takes an open TypeScript file’s types from its server, not twice', () => {
    const [file] = lib.mergeProblems(before, [served('/p/src/a.ts', 'typescript', true, [[7, 2322, 1]])], '/p');
    expect(file?.diagnostics.map((d) => [d.line, d.source])).toEqual([
      [2, 'oxlint eslint(no-undef)'],
      [7, 'typescript TS2322'],
    ]);
  });

  it('keeps tsc’s once the file is closed, each problem once', () => {
    const closed = served('/p/src/a.ts', 'typescript', false, []);
    expect(lib.mergeProblems(before, [closed], '/p')).toEqual(before);
    const same = served('/p/src/a.ts', 'typescript', false, [[5, 2322, 1]]);
    expect(lib.mergeProblems(before, [same], '/p')[0]?.diagnostics).toHaveLength(2);
  });

  it('adds files no linter read, without hints, other folders or build output', () => {
    const files = lib.mergeProblems(
      before,
      [
        served('/p/crate/b.rs', 'rust', false, [
          [1, 'E0308', 1],
          [2, 'unused', 4],
        ]),
        served('/p/target/debug/out.rs', 'rust', false, [[1, 'E1', 1]]),
        served('/else/c.rs', 'rust', false, [[1, 'E1', 1]]),
      ],
      '/p',
    );
    expect(files.map((f) => f.path)).toEqual(['crate/b.rs', 'src/a.ts']);
    expect(files[0]?.diagnostics.map((d) => [d.line, d.column, d.source])).toEqual([[1, 3, 'rustc E0308']]);
  });

  it('drops a file its server says is clean', () => {
    const types = [{ path: 'a.ts', diagnostics: [linted(5, 'typescript TS2322')] }];
    expect(lib.mergeProblems(types, [served('/p/a.ts', 'typescript', true, [])], '/p')).toEqual([]);
  });
});

describe('filterProblems', () => {
  const files = [
    { path: 'src/pay.ts', diagnostics: [linted(1, 'oxlint no-undef'), linted(2, 'typescript TS1', 'warning')] },
    { path: 'src/b.ts', diagnostics: [linted(3, 'typescript TS2')] },
  ];
  const all = new Set<Diagnostic['severity']>(['error', 'warning', 'info']);

  it('reads the path, the message and the source', () => {
    expect(lib.filterProblems(files, 'PAY', all)).toEqual([files[0]]);
    expect(lib.filterProblems(files, 'no-undef', all)[0]?.diagnostics).toHaveLength(1);
    expect(lib.filterProblems(files, 'nothing', all)).toEqual([]);
  });

  it('keeps the severities asked', () => {
    expect(lib.filterProblems(files, '', new Set<Diagnostic['severity']>(['warning']))).toEqual([
      { path: 'src/pay.ts', diagnostics: [linted(2, 'typescript TS1', 'warning')] },
    ]);
    expect(lib.countOf(files, 'error')).toBe(2);
  });
});

describe('matters', () => {
  it('follows sources and configurations, not what tools write', () => {
    for (const path of ['src/a.tsx', 'a.py', 'x/tsconfig.app.json', '.oxlintrc.json', 'eslint.config.mjs'])
      expect(lib.matters(path), path).toBe(true);
    for (const path of ['README.md', 'packages/a/dist/a.js', 'node_modules/x/a.ts', 'a.tsbuildinfo', 'src'])
      expect(lib.matters(path), path).toBe(false);
  });
});
