import { describe, expect, it } from 'vitest';

import {
  applyTextEdits,
  kindLabel,
  locationsOf,
  offsetOf,
  operations,
  serverRequest,
  settingsSection,
  sortActions,
  type TextEdit,
} from './lspProtocol';

const edit = (sl: number, sc: number, el: number, ec: number, newText: string): TextEdit => ({
  range: { start: { line: sl, character: sc }, end: { line: el, character: ec } },
  newText,
});

describe('text edits', () => {
  it('places positions in UTF-16, clamped to the line', () => {
    const text = 'a😀b\nsecond';
    expect(offsetOf(text, { line: 0, character: 3 })).toBe(3);
    expect(offsetOf(text, { line: 0, character: 99 })).toBe(4);
    expect(offsetOf(text, { line: 1, character: 2 })).toBe(7);
    expect(offsetOf(text, { line: 9, character: 0 })).toBe(text.length);
  });

  it('applies every edit against the original text', () => {
    const text = "import { b } from './b';\nconst x = 1;\n";
    expect(
      applyTextEdits(text, [
        edit(1, 6, 1, 7, 'y'),
        edit(0, 0, 0, 0, "import { a } from './a';\n"),
        edit(0, 0, 0, 0, '// header\n'),
      ]),
    ).toBe("import { a } from './a';\n// header\nimport { b } from './b';\nconst y = 1;\n");
  });
});

describe('workspace edits', () => {
  it('reads documentChanges in order, files as paths', () => {
    const ops = operations({
      documentChanges: [
        { kind: 'create', uri: 'file:///p/src/new%20file.ts' },
        { textDocument: { uri: 'file:///p/src/a.ts', version: 3 }, edits: [edit(0, 0, 0, 0, 'x')] },
        { textDocument: { uri: 'file:///p/src/empty.ts' }, edits: [] },
        { kind: 'rename', oldUri: 'file:///p/a.ts', newUri: 'file:///p/b.ts', options: { overwrite: true } },
        { kind: 'delete', uri: 'file:///p/old', options: { recursive: true } },
      ],
      changes: { 'file:///p/ignored.ts': [edit(0, 0, 0, 0, 'y')] },
    });
    expect(ops.map((o) => o.kind)).toEqual(['create', 'edit', 'rename', 'delete']);
    expect(ops[0]).toEqual({ kind: 'create', path: '/p/src/new file.ts', overwrite: false, ignoreIfExists: false });
    expect(ops[2]).toEqual({ kind: 'rename', from: '/p/a.ts', to: '/p/b.ts', overwrite: true, ignoreIfExists: false });
  });

  it('falls back to changes, file by file', () => {
    const ops = operations({
      changes: { 'file:///p/a.ts': [edit(0, 0, 0, 0, 'x')], 'file:///p/b.ts': [edit(1, 0, 1, 0, 'y')] },
    });
    expect(ops.map((o) => (o.kind === 'edit' ? o.path : ''))).toEqual(['/p/a.ts', '/p/b.ts']);
  });
});

describe('server requests', () => {
  it('tells requests from answers and notifications', () => {
    expect(serverRequest('{"jsonrpc":"2.0","id":3,"method":"workspace/configuration","params":{}}')).toEqual({
      id: 3,
      method: 'workspace/configuration',
      params: {},
    });
    expect(serverRequest('{"jsonrpc":"2.0","id":3,"result":{"method":"x"}}')).toBeNull();
    expect(serverRequest('{"jsonrpc":"2.0","method":"window/logMessage","params":{"id":1}}')).toBeNull();
    expect(serverRequest('not json "method" "id"')).toBeNull();
  });

  it('answers configuration sections from the settings', () => {
    const settings = { json: { schemas: [{ url: 'u' }] }, yaml: { validate: true } };
    expect(settingsSection(settings, 'json.schemas')).toEqual([{ url: 'u' }]);
    expect(settingsSection(settings, 'yaml')).toEqual({ validate: true });
    expect(settingsSection(settings, 'css.lint')).toBeNull();
    expect(settingsSection(settings, undefined)).toBe(settings);
    expect(settingsSection(null, 'html')).toBeNull();
  });
});

describe('code actions', () => {
  it('lists fixes first, preferred first, disabled last in their group', () => {
    const actions = [
      { title: 'Organize imports', kind: 'source.organizeImports', preferred: false, disabled: null },
      { title: 'Extract', kind: 'refactor.extract', preferred: false, disabled: null },
      { title: 'Ignore', kind: 'quickfix', preferred: false, disabled: null },
      { title: 'Off', kind: 'quickfix', preferred: false, disabled: 'No' },
      { title: 'Import', kind: 'quickfix', preferred: true, disabled: null },
    ];
    expect(sortActions(actions).map((a) => a.title)).toEqual([
      'Import',
      'Ignore',
      'Off',
      'Extract',
      'Organize imports',
    ]);
    expect(kindLabel('refactor.extract.constant')).toBe('Extract');
    expect(kindLabel('source.fixAll.eslint')).toBe('Fix all');
    expect(kindLabel('')).toBe('');
  });
});

describe('locationsOf', () => {
  const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } };
  it('reads one place, a list or links, each place once', () => {
    expect(locationsOf({ uri: 'file:///a.ts', range })).toEqual([{ uri: 'file:///a.ts', range }]);
    expect(
      locationsOf([
        {
          targetUri: 'file:///b.ts',
          targetRange: { start: { line: 0, character: 0 }, end: range.end },
          targetSelectionRange: range,
        },
        { uri: 'file:///b.ts', range },
      ]),
    ).toEqual([{ uri: 'file:///b.ts', range }]);
  });
  it('is empty for no answer or a wrong one', () => {
    expect(locationsOf(null)).toEqual([]);
    expect(locationsOf([])).toEqual([]);
    expect(locationsOf([{ uri: 'file:///a.ts' }])).toEqual([]);
  });
});
