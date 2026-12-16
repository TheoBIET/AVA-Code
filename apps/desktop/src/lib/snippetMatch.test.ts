import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import type { Snippet } from './api';
import { matchingSnippets, overtyped, variablesAt } from './snippetMatch';

const snippet = (prefix: string, languages: string[] = []): Snippet => ({
  name: prefix,
  prefixes: [prefix],
  body: prefix,
  description: null,
  languages,
});
const all = [snippet('log', ['typescript']), snippet('#region'), snippet('for-of')];
const found = (typed: string, language = 'typescript') =>
  matchingSnippets(all, typed, language).map((m) => [m.prefix, typed.slice(m.from)]);

describe('matchingSnippets', () => {
  it('keeps those of the file’s language', () => {
    expect(found('  lo', 'rust').map(([p]) => p)).toEqual(['#region', 'for-of']);
  });
  it('starts at the word, or at all a prefix has in common with the text', () => {
    expect(found('  lo')).toContainEqual(['log', 'lo']);
    expect(found('  #reg')).toContainEqual(['#region', '#reg']);
    expect(found('x(for-o')).toContainEqual(['for-of', 'for-o']);
  });
});

describe('variablesAt', () => {
  it('says the file, the date and what was typed over', () => {
    let state = EditorState.create({ doc: 'a\nsome text', selection: { anchor: 2, head: 6 }, extensions: [overtyped] });
    state = state.update({ ...state.replaceSelection('i'), userEvent: 'input.type' }).state;
    state = state.update({ ...state.replaceSelection('f'), userEvent: 'input.type' }).state;
    const project = { root: '/dev/halden', name: 'Halden' };
    const value = variablesAt(state, 2, 'src/pay.test.ts', 'copied', project, new Date(2026, 2, 4, 5, 6, 7));
    const read = (names: string) => names.split(' ').map((n) => value(n));
    expect(read('TM_FILENAME TM_FILENAME_BASE TM_DIRECTORY TM_FILEPATH RELATIVE_FILEPATH')).toEqual([
      'pay.test.ts',
      'pay.test',
      '/dev/halden/src',
      '/dev/halden/src/pay.test.ts',
      'src/pay.test.ts',
    ]);
    expect(read('TM_SELECTED_TEXT TM_LINE_NUMBER CLIPBOARD WORKSPACE_NAME')).toEqual(['some', '2', 'copied', 'Halden']);
    expect(read('CURRENT_YEAR CURRENT_MONTH CURRENT_MONTH_NAME_SHORT CURRENT_DATE CURRENT_HOUR')).toEqual([
      '2026',
      '03',
      'Mar',
      '04',
      '05',
    ]);
    expect(value('NOPE')).toBeUndefined();
    expect(value('toString')).toBeUndefined();
  });
});
