import { snippet } from '@codemirror/autocomplete';
import { EditorState, type Transaction } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { expandSnippet, templateOf, unmarked } from './snippetSyntax';

const VALUES: Record<string, string> = {
  TM_FILENAME: 'pay-button.test.tsx',
  TM_FILENAME_BASE: 'pay-button',
  TM_SELECTED_TEXT: '',
  CLIPBOARD: 'a {\n    b\n  }',
};
const variables = (name: string) => VALUES[name];
const expand = (body: string, base = '', unit = '  ') => expandSnippet(body, variables, base, unit);
const at = (body: string) => {
  const { text, stops } = expand(body);
  return { text, stops: stops.map((s) => [s.stop, text.slice(s.from, s.to)]) };
};

describe('expandSnippet', () => {
  it('reads tab stops, defaults and choices, and ends on $0', () => {
    expect(at('for (const ${1:item} of ${2:list}) {\n\t$0\n}')).toEqual({
      text: 'for (const item of list) {\n  \n}',
      stops: [
        [1, 'item'],
        [2, 'list'],
        [0, ''],
      ],
    });
    expect(at('${1|one,t\\,wo,three|}$2')).toEqual({
      text: 'one',
      stops: [
        [1, 'one'],
        [2, ''],
        [0, ''],
      ],
    });
    expect(at('${1|a\\,b,c|}').text).toBe('a,b');
  });

  it('repeats a default wherever its number is', () => {
    expect(at("console.log('$1', ${1:value})").text).toBe("console.log('value', value)");
  });

  it('flattens a placeholder inside another', () => {
    expect(at('f(${1:a, ${2:b}})')).toEqual({
      text: 'f(a, b)',
      stops: [
        [1, 'a, b'],
        [0, ''],
      ],
    });
    expect(at('${1:$1 again}').text).toBe('$1 again'.replace('$1', ''));
  });

  it('keeps escapes, lone dollars and broken syntax as text', () => {
    expect(at('\\$1 costs $ 5 \\} \\\\ ${1:{ a: 1 \\}}').text).toBe('$1 costs $ 5 } \\ { a: 1 }');
    expect(at('${oops').text).toBe('${oops');
    expect(at('`${${1:name}}`').text).toBe('`${name}`');
  });

  it('writes variables, their defaults and their transforms', () => {
    expect(at('$TM_FILENAME').text).toBe('pay-button.test.tsx');
    expect(at('${TM_SELECTED_TEXT:nothing}').text).toBe('nothing');
    expect(at('$NOPE').text).toBe('NOPE');
    expect(at('${TM_FILENAME_BASE/(.*)/${1:/pascalcase}/}').text).toBe('PayButton');
    expect(at('${TM_FILENAME/(.*)\\.test\\..+$/$1/}').text).toBe('pay-button');
    expect(at('${TM_FILENAME_BASE/(x)?.*/${1:?yes:no}/}').text).toBe('no');
    expect(at('${TM_FILENAME_BASE/-/_/g}').text).toBe('pay_button');
  });

  it('indents the lines after the first, and the text of variables with them', () => {
    expect(expand('if (x) {\n\t$CLIPBOARD\n}', '    ').text).toBe('if (x) {\n      a {\n        b\n      }\n    }');
  });
});

describe('templateOf', () => {
  /** What CodeMirror writes, and what it selects first. */
  const insert = (body: string) => {
    const state = EditorState.create({ doc: '' });
    const done: { tr: Transaction | null } = { tr: null };
    snippet(templateOf(expand(body)))({ state, dispatch: (tr) => (done.tr = tr) }, null, 0, 0);
    const text = unmarked(done.tr?.newDoc.toString() ?? '');
    const { main } = done.tr?.newSelection ?? state.selection;
    return { text, selected: text.slice(main.from, main.to), from: main.from };
  };

  it('goes through CodeMirror with its braces, lines and positions', () => {
    const all = insert('a {\n\t#{x} ${x} ${2:{\\}} ${1:{\n\tb\\}}\n}');
    expect(all.text).toBe('a {\n  #{x} x {} {\n  b}\n}');
    expect(all.selected).toBe('{\n  b}');
    expect(insert('x$0y')).toEqual({ text: 'xy', selected: '', from: 1 });
    expect(insert('no stop')).toEqual({ text: 'no stop', selected: '', from: 7 });
  });
});
