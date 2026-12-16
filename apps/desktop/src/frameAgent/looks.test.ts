import { describe, expect, test } from 'vitest';

import { nested, readSheets, seesThrough, type SheetRule, unescapeClass } from './looks';

const style = (css: Record<string, string>) => ({
  length: Object.keys(css).length,
  item: (i: number) => Object.keys(css)[i] ?? '',
  getPropertyValue: (name: string) => css[name] ?? '',
});
const rule = (selectorText: string, css: Record<string, string> = {}, cssRules: SheetRule[] = []): SheetRule => ({
  selectorText,
  style: style(css),
  cssRules,
});
const media = (mediaText: string, cssRules: SheetRule[]): SheetRule => ({ media: { mediaText }, cssRules });

const sheet = [
  rule(':root, :host', { '--spacing': '0.25rem', '--text-sm': '1rem', '--text-sm--line-height': '1', '--x': '1' }),
  rule('.p-4', { padding: '1rem' }),
  // Tailwind 4 nests the condition in the class; Tailwind 3 nests the class in it.
  rule('.md\\:p-8', {}, [media('(min-width: 48rem)', [{ style: style({ padding: '2rem' }) }])]),
  media('(min-width: 64rem)', [rule('.lg\\:p-10', { padding: '3rem' })]),
  rule('.hover\\:p-1', {}, [rule('&:hover', { padding: '1px' })]),
  rule('.bg-surface', { 'background-color': 'var(--surface)' }),
  rule('.text-sm', { 'font-size': 'var(--text-sm)' }),
  rule('.bg-transparent', { 'background-color': 'transparent' }),
];

const classes = ['p-4', 'md:p-8', 'lg:p-10', 'hover:p-1', 'other'];
const read = (wide: string[]) =>
  readSheets(
    [sheet],
    classes,
    (selector) => !selector.includes(':hover'),
    (query) => wide.includes(query),
  );

describe('readSheets', () => {
  test('the classes that apply at this size, not those of a state', () => {
    expect(read([]).active).toEqual(['p-4']);
    expect(read(['(min-width: 48rem)']).active).toEqual(['p-4', 'md:p-8']);
    expect(read(['(min-width: 48rem)', '(min-width: 64rem)']).active).toEqual(['p-4', 'md:p-8', 'lg:p-10']);
  });

  test('the theme’s sizes and the colours its classes name', () => {
    expect(read([]).theme).toEqual(['spacing', 'text-sm']);
    expect(read([]).colors).toEqual({ surface: 'var(--surface)' });
  });
});

test('a selector’s class and a nested selector, as they read whole', () => {
  expect(unescapeClass('max-md\\:p-\\[17px\\]')).toBe('max-md:p-[17px]');
  expect(unescapeClass('\\32xl\\:p-4')).toBe('2xl:p-4');
  expect(nested('&:hover', '.a')).toBe(':is(.a):hover');
  expect(nested('.b', '.a')).toBe(':is(.a) .b');
});

test('an empty link laid over a card is seen through', () => {
  const link = { tagName: 'A', childElementCount: 0, textContent: ' ' };
  const clear = {
    position: 'absolute',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    backgroundImage: 'none',
    borderTopWidth: '0px',
  };
  expect(seesThrough(link, clear)).toBe(true);
  expect(seesThrough({ ...link, textContent: 'Play' }, clear)).toBe(false);
  expect(seesThrough(link, { ...clear, backgroundColor: 'rgb(0, 0, 0)' })).toBe(false);
  expect(seesThrough(link, { ...clear, position: 'static' })).toBe(false);
});
