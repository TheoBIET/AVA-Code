import { ensureSyntaxTree, LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { indentScopes, pinnedScopes, scopesAt } from './stickyScroll';

async function stateOf(file: string, lines: string[]): Promise<EditorState> {
  const support = await LanguageDescription.matchFilename(languages, file)?.load();
  const state = EditorState.create({ doc: lines.join('\n'), extensions: support ? [support] : [] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  // The state takes the finished tree with its next transaction.
  return state.update({}).state;
}
/** The lines heading the scopes around a line. */
const headers = (state: EditorState, line: number, own = false) => scopesAt(state, line, own).map((s) => s.line);

describe('scopesAt', () => {
  it('nests a class, its method and the blocks in it', async () => {
    const state = await stateOf('a.ts', [
      'class Cart {', // 1
      '  total(', // 2
      '    items: Item[],', // 3
      '    tax: { rate: number },', // 4
      '  ): number {', // 5
      '    if (items.length === 0) {', // 6
      '      return 0;', // 7
      '    } else {', // 8
      '      return 1;', // 9
      '    }', // 10
      '  }', // 11
      '}', // 12
      'const after = 1;', // 13
    ]);
    expect(headers(state, 1)).toEqual([]);
    // The method is headed by its name, not by the end of its parameters.
    expect(headers(state, 7)).toEqual([1, 2, 6]);
    expect(headers(state, 9)).toEqual([1, 2, 8]);
    expect(headers(state, 13)).toEqual([]);
    // Partly out of view, a line heads the scope it opens.
    expect(headers(state, 6, true)).toEqual([1, 2, 6]);
    expect(headers(state, 8, true)).toEqual([1, 2, 8]);
    expect(headers(state, 11, true)).toEqual([1, 2]);
  });

  it('leaves out what folds without being a scope, and decorators', async () => {
    const state = await stateOf('a.ts', [
      '/**', // 1
      ' * Words.', // 2
      ' */', // 3
      "@Component({ name: 'x' })", // 4
      'class View {', // 5
      '  a = 1;', // 6
      '}',
    ]);
    expect(headers(state, 2)).toEqual([]);
    expect(headers(state, 6)).toEqual([5]);
  });

  it('follows JSX, and the components around it', async () => {
    const state = await stateOf('a.tsx', [
      'export function App({', // 1
      '  name,', // 2
      '}: {', // 3
      '  name: string;', // 4
      '}) {', // 5
      '  return (', // 6
      '    <main>', // 7
      '      <p>{name}</p>', // 8
      '    </main>', // 9
      '  );', // 10
      '}', // 11
    ]);
    expect(headers(state, 8)).toEqual([1, 7]);
    expect(headers(state, 10)).toEqual([1]);
  });

  it('reads Python and Rust by their own syntax', async () => {
    const python = await stateOf('a.py', [
      'class A:', // 1
      '    def f(', // 2
      '        self,', // 3
      '    ):', // 4
      '        for x in y:', // 5
      '            g(x)', // 6
      '    def h(self):', // 7
      '        pass', // 8
    ]);
    expect(headers(python, 6)).toEqual([1, 2, 5]);
    expect(headers(python, 8)).toEqual([1, 7]);
    const rust = await stateOf('a.rs', [
      'impl A {',
      '    fn f(',
      '        a: u8,',
      '    ) -> u8 {',
      '        a',
      '    }',
      '}',
    ]);
    expect(headers(rust, 5)).toEqual([1, 2]);
  });

  it('has nothing to pin in prose', async () => {
    const state = await stateOf('a.md', ['# Title', '', 'A paragraph', 'on lines', '- a', '  b']);
    expect(headers(state, 4)).toEqual([]);
    expect(headers(EditorState.create({ doc: 'a\n  b\n  c' }), 3)).toEqual([]);
  });
});

describe('indentScopes', () => {
  const doc = Text.of([
    'if a; then', // 1
    '  for x in y; do', // 2
    '', // 3
    '    echo $x', // 4
    '  done', // 5
    'fi', // 6
    'echo', // 7
  ]);
  it('reads the scopes and their ends', () => {
    expect(indentScopes(doc, 4)).toEqual([
      { line: 1, end: doc.line(6).to },
      { line: 2, end: doc.line(5).to },
    ]);
    expect(indentScopes(doc, 3).map((s) => s.line)).toEqual([1, 2]);
    expect(indentScopes(doc, 7)).toEqual([]);
    expect(indentScopes(doc, 2, true).map((s) => s.line)).toEqual([1, 2]);
  });
  it('names a scope by the line above a lone brace, or above the end of the parameters', () => {
    expect(indentScopes(Text.of(['fn f(', '  a: u8,', ') -> u8 {', '  a', '}']), 4).map((s) => s.line)).toEqual([1]);
    expect(indentScopes(Text.of(['void f()', '{', '  a();', '}']), 3).map((s) => s.line)).toEqual([1]);
  });
});

describe('pinnedScopes', () => {
  const lines = ['function a() {', '  if (x) {', '    y();', '    y();', '    y();', '  }', '}', 'z();', 'z();'];
  /** The lines pinned with the view's top so many lines down, its lines one high. */
  const at = (state: EditorState, top: number) =>
    pinnedScopes(state, {
      lineHeight: 1,
      lineAt: (offset) => {
        const line = Math.min(Math.floor(top + offset), state.doc.lines - 1);
        return { number: line + 1, cut: line < top + offset };
      },
    }).map((s) => s.line);

  it('pins one more line per scope the view is deeper in', async () => {
    const state = await stateOf('a.js', lines);
    expect(at(state, 0)).toEqual([]);
    expect(at(state, 0.5)).toEqual([1, 2]);
    expect(at(state, 2)).toEqual([1, 2]);
    // The `if` ends under the first pinned line: only the function is left.
    expect(at(state, 5)).toEqual([1]);
    expect(at(state, 7)).toEqual([]);
  });

  it('stops at five', async () => {
    const deep = Array.from({ length: 8 }, (_, i) => `${' '.repeat(i)}if (x) {`);
    const state = await stateOf('a.js', [...deep, ...Array.from({ length: 20 }, () => '        y();')]);
    expect(at(state, 12)).toEqual([1, 2, 3, 4, 5]);
  });
});
