import { describe, expect, it } from 'vitest';

import {
  colorFromInput,
  colorTokens,
  fontChoices,
  isColorValue,
  parseNumber,
  pickerHex,
  patchEach,
  relativeTime,
  setEach,
  sharedValue,
  tokenOf,
} from './props';
import type { Doc, Node } from './types';

const node = (id: string, over: Partial<Node> = {}): Node => ({ id, type: 'rect', ...over });
const doc = (nodes: Node[]): Doc => ({
  version: 1,
  pages: [],
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  tokens: { light: {}, dark: {} },
});

describe('sharedValue', () => {
  it('is the value when all agree, by content', () => {
    const a = node('a', { radius: [1, 1, 1, 1] });
    const b = node('b', { radius: [1, 1, 1, 1] });
    expect(sharedValue([a, b], (n) => n.radius)).toEqual({ mixed: false, value: [1, 1, 1, 1] });
  });
  it('is mixed when they differ, also against none', () => {
    expect(sharedValue([node('a', { opacity: 1 }), node('b', { opacity: 0.5 })], (n) => n.opacity)).toEqual({
      mixed: true,
    });
    expect(sharedValue([node('a', { opacity: 1 }), node('b')], (n) => n.opacity)).toEqual({ mixed: true });
  });
  it('is none for nothing', () => {
    expect(sharedValue([], (n) => n.opacity)).toEqual({ mixed: false, value: undefined });
  });
});

describe('parseNumber', () => {
  it('reads numbers with a comma and clamps', () => {
    expect(parseNumber(' 12,5 ')).toBe(12.5);
    expect(parseNumber('-3', { min: 0 })).toBe(0);
    expect(parseNumber('3.6', { integer: true })).toBe(4);
    expect(parseNumber('2', { max: 1 })).toBe(1);
  });
  it('refuses what is not a number', () => {
    expect(parseNumber('')).toBeNull();
    expect(parseNumber('abc')).toBeNull();
    expect(parseNumber('1e5')).toBeNull();
  });
  it('drops floating-point dust', () => {
    expect(parseNumber('0.30000000000000004')).toBe(0.3);
  });
});

describe('patchEach and setEach', () => {
  it('lays the patch over each node own attribute', () => {
    const d = doc([node('a', { layout: { gap: 4, wrap: true } }), node('b')]);
    expect(patchEach(d, ['a', 'b', 'gone'], 'layout', { gap: 8 }, { mode: 'flex' })).toEqual([
      { op: 'set', id: 'a', attr: 'layout', value: { gap: 8, wrap: true } },
      { op: 'set', id: 'b', attr: 'layout', value: { mode: 'flex', gap: 8 } },
    ]);
  });
  it('leaves out a field patched to undefined', () => {
    const d = doc([node('a', { layout: { gap: 4, wrap: true } })]);
    expect(patchEach(d, ['a'], 'layout', { wrap: undefined })).toEqual([
      { op: 'set', id: 'a', attr: 'layout', value: { gap: 4 } },
    ]);
  });
  it('sets one attribute on every node', () => {
    expect(setEach(['a', 'b'], 'opacity', 0.5)).toHaveLength(2);
  });
});

describe('colours and fonts', () => {
  const tokens = {
    light: { primary: '#111111', accent: 'var(--primary)', 'font-sans': "'Inter', sans-serif", radius: '8px' },
    dark: { primary: '#eeeeee' },
  };
  it('lists the tokens that resolve to colours', () => {
    expect(colorTokens(tokens, 'dark')).toEqual([
      { name: 'accent', value: '#eeeeee' },
      { name: 'primary', value: '#eeeeee' },
    ]);
  });
  it('recognises colour literals and a lone var()', () => {
    expect(isColorValue('oklch(0.5 0.1 200)')).toBe(true);
    expect(isColorValue('8px')).toBe(false);
    expect(tokenOf('var(--primary)')).toBe('primary');
    expect(tokenOf('#fff')).toBeNull();
  });
  it('offers font tokens, then families without duplicates', () => {
    expect(fontChoices(['Zed', 'Arial', 'Arial'], tokens, 'light')).toEqual({
      tokens: [{ name: 'font-sans', value: "'Inter', sans-serif" }],
      families: ['Arial', 'Zed'],
    });
  });
});

describe('relativeTime', () => {
  it('speaks in minutes, hours and days', () => {
    expect(relativeTime(1000, 20_000)).toBe('just now');
    expect(relativeTime(0, 5 * 60_000)).toBe('5 min ago');
    expect(relativeTime(0, 3 * 3_600_000)).toBe('3 h ago');
    expect(relativeTime(0, 2 * 86_400_000)).toBe('2 d ago');
  });
});

describe('pickerHex and colorFromInput', () => {
  it('keeps all the digits of a hex colour', () => {
    expect(pickerHex('#d4d4d8')).toBe('#d4d4d8');
    expect(pickerHex('#ff0000')).toBe('#ff0000');
    expect(pickerHex('#fff')).toBe('#ffffff');
    expect(pickerHex('#11223344')).toBe('#112233');
    expect(pickerHex('oklch(0.5 0 0)')).toBe('#000000');
    expect(pickerHex(null)).toBe('#000000');
  });
  it('turns a token name into var()', () => {
    expect(colorFromInput('destructive', ['destructive'])).toBe('var(--destructive)');
    expect(colorFromInput('--x', ['x'])).toBe('var(--x)');
    expect(colorFromInput(' #123456 ', ['x'])).toBe('#123456');
    expect(colorFromInput('unknown', ['x'])).toBe('unknown');
  });
});
