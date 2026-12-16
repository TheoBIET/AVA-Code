import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { type FileSymbol, guessSymbols, siblingsOf, symbolsAround } from './symbols';

const lines = [
  'const A = 1;', // 1
  'export function pay({', // 2
  '  cart,', // 3
  '}: {', // 4
  '  cart: Cart;', // 5
  '}) {', // 6
  '  function inner() {', // 7
  '    return 1;', // 8
  '  }', // 9
  '', // 10
  '  return inner();', // 11
  '}', // 12
  '', // 13
  'class B', // 14
  '{', // 15
  '}', // 16
  'def_x = 2', // 17
];
const doc = Text.of(lines);
const symbols = guessSymbols(doc);
const names = (list: FileSymbol[]) => list.map((s) => s.name);
const around = (line: number) => names(symbolsAround(symbols, doc.line(line).to));

describe('guessSymbols', () => {
  it('ends each symbol where its indentation does', () => {
    expect(symbols.map((s) => [s.name, s.line, doc.lineAt(s.end).number])).toEqual([
      ['A', 1, 1],
      ['pay', 2, 12],
      ['inner', 7, 9],
      ['B', 14, 16],
    ]);
  });
});

describe('symbolsAround', () => {
  it('gives the chain at a position, the outermost first', () => {
    expect(around(5)).toEqual(['pay']);
    expect(around(8)).toEqual(['pay', 'inner']);
    expect(around(11)).toEqual(['pay']);
    expect(around(13)).toEqual([]);
    expect(around(17)).toEqual([]);
  });
});

describe('siblingsOf', () => {
  it('lists what shares a parent', () => {
    const [a, , inner] = symbols;
    expect(a && names(siblingsOf(symbols, a))).toEqual(['A', 'pay', 'B']);
    expect(inner && names(siblingsOf(symbols, inner))).toEqual(['inner']);
  });
});
