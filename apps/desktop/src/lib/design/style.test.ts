import { describe, expect, it } from 'vitest';

import { fontFamiliesOf } from './fonts';
import { nodeStyle } from './style';
import { mergeTokens, resolveValue, type TokenSet } from './tokens';
import type { Doc, Node } from './types';

const none: TokenSet = { light: {}, dark: {} };
const frame = (over: Partial<Node> = {}): Node => ({ id: 'f', type: 'frame', ...over });
const rect = (over: Partial<Node> = {}): Node => ({ id: 'r', type: 'rect', ...over });

describe('resolveValue', () => {
  it('passes literals through', () => {
    expect(resolveValue('#0f172a', none, 'light')).toBe('#0f172a');
  });
  it('follows a chain', () => {
    const t: TokenSet = { light: { a: 'var(--b)', b: 'var(--c)', c: '#123456' }, dark: {} };
    expect(resolveValue('var(--a)', t, 'light')).toBe('#123456');
  });
  it('uses the fallback on a miss', () => {
    expect(resolveValue('var(--nope, #fff)', none, 'light')).toBe('#fff');
    expect(resolveValue('var(--nope)', none, 'light')).toBeNull();
  });
  it('stops on a loop', () => {
    const t: TokenSet = { light: { a: 'var(--b)', b: 'var(--a)' }, dark: {} };
    expect(resolveValue('var(--a)', t, 'light')).toBeNull();
  });
  it('substitutes vars nested in a larger value', () => {
    const t: TokenSet = { light: { a: '10px' }, dark: {} };
    expect(resolveValue('calc(var(--a) - 2px)', t, 'light')).toBe('calc(10px - 2px)');
  });
  it('prefers dark values in dark mode and falls back to light', () => {
    const t: TokenSet = { light: { a: '#fff', b: '#111' }, dark: { a: '#000' } };
    expect(resolveValue('var(--a)', t, 'dark')).toBe('#000');
    expect(resolveValue('var(--b)', t, 'dark')).toBe('#111');
  });
});

describe('mergeTokens', () => {
  it('lets the repo win', () => {
    const merged = mergeTokens(
      { light: { a: '1', b: '2' }, dark: {} },
      { light: { a: '9' }, dark: { a: '8' }, files: [], classes: {} },
    );
    expect(merged.light).toEqual({ a: '9', b: '2' });
    expect(merged.dark).toEqual({ a: '8' });
    expect(mergeTokens({ light: { a: '1' }, dark: {} }, null).light).toEqual({ a: '1' });
  });
});

describe('nodeStyle', () => {
  it('lays out a column flex frame', () => {
    const s = nodeStyle(
      frame({ layout: { direction: 'column', gap: 16, padding: [24, 24, 24, 24] } }),
      frame({ layout: { direction: 'column' } }),
      none,
      'light',
    );
    expect(s).toMatchObject({ display: 'flex', flexDirection: 'column', gap: 16, padding: '24px 24px 24px 24px' });
  });
  it('sizes fill children by axis', () => {
    const parent = frame({ layout: { direction: 'column' } });
    const child = rect({ sizing: { h: 'fill', v: 'fill' } });
    const s = nodeStyle(child, parent, none, 'light');
    expect(s.alignSelf).toBe('stretch');
    expect(s.flex).toBe('1 1 0');
    expect(s.minHeight).toBe(0);
    expect(s.width).toBeUndefined();
  });
  it('hugs and fixes on the main axis', () => {
    const parent = frame({ layout: { direction: 'row' } });
    const hug = nodeStyle(rect({ sizing: { h: 'hug' }, height: 10 }), parent, none, 'light');
    expect(hug).toMatchObject({ width: 'fit-content', flexShrink: 0, height: 10 });
  });
  it('fills with percentages in a plain parent', () => {
    const s = nodeStyle(rect({ sizing: { h: 'fill' }, height: 4 }), frame({ layout: { mode: 'none' } }), none, 'light');
    expect(s.width).toBe('100%');
  });
  it('positions absolute children', () => {
    const s = nodeStyle(rect({ absolute: true, parent: 'f', x: 5, y: 7, width: 1, height: 1 }), frame(), none, 'light');
    expect(s).toMatchObject({ position: 'absolute', left: 5, top: 7 });
  });
  it('resolves a token fill through the repo token', () => {
    const t = mergeTokens(
      { light: { primary: '#000' }, dark: {} },
      { light: { primary: '#ff0000' }, dark: {}, files: [], classes: {} },
    );
    const s = nodeStyle(rect({ fills: [{ color: 'var(--primary)' }] }), null, t, 'light');
    expect(s.backgroundColor).toBe('#ff0000');
  });
  it('gives transparent for looping tokens', () => {
    const t: TokenSet = { light: { a: 'var(--a)' }, dark: {} };
    expect(nodeStyle(rect({ fills: [{ color: 'var(--a)' }] }), null, t, 'light').backgroundColor).toBe('transparent');
  });
  it('picks the dark value in dark mode', () => {
    const t: TokenSet = { light: { bg: '#fff' }, dark: { bg: '#000' } };
    expect(nodeStyle(rect({ fills: [{ color: 'var(--bg)' }] }), null, t, 'dark').backgroundColor).toBe('#000');
  });
  it('draws strokes by alignment', () => {
    const inside = nodeStyle(
      rect({ strokes: [{ color: '#111', width: 2 }], shadows: [{ color: '#222', y: 4, blur: 8 }] }),
      null,
      none,
      'light',
    );
    expect(inside.boxShadow).toBe('inset 0px 0px 0px 2px #111, 0px 4px 8px 0px #222');
    expect(
      nodeStyle(rect({ strokes: [{ color: '#111', width: 1, align: 'center' }] }), null, none, 'light').border,
    ).toBe('1px solid #111');
    expect(
      nodeStyle(rect({ strokes: [{ color: '#111', width: 1, align: 'outside' }] }), null, none, 'light').outline,
    ).toBe('1px solid #111');
  });
  it('mixes fill opacity and draws gradients', () => {
    expect(nodeStyle(rect({ fills: [{ color: '#fff', opacity: 0.5 }] }), null, none, 'light').backgroundColor).toBe(
      'color-mix(in oklab, #fff 50%, transparent)',
    );
    const g = nodeStyle(
      rect({
        fills: [
          {
            gradient: {
              angle: 135,
              stops: [
                { color: '#000', at: 0 },
                { color: '#fff', at: 1 },
              ],
            },
          },
        ],
      }),
      null,
      none,
      'light',
    );
    expect(g.background).toBe('linear-gradient(135deg, #000 0%, #fff 100%)');
  });
  it('styles text', () => {
    const s = nodeStyle(
      {
        id: 't',
        type: 'text',
        text: 'a\nb',
        fills: [{ color: '#333' }],
        font: { family: 'Inter', size: 14, weight: 600, lineHeight: 1.5 },
        textAlign: 'center',
      },
      null,
      none,
      'light',
    );
    expect(s).toMatchObject({
      margin: 0,
      color: '#333',
      fontFamily: "'Inter'",
      fontSize: 14,
      fontWeight: 600,
      lineHeight: 1.5,
      textAlign: 'center',
      whiteSpace: 'pre-line',
    });
  });
  it('resolves a font token', () => {
    const t: TokenSet = { light: { 'font-sans': 'Geist, sans-serif' }, dark: {} };
    const s = nodeStyle(
      { id: 't', type: 'text', font: { family: 'var(--font-sans)', size: 12, weight: 400 } },
      null,
      t,
      'light',
    );
    expect(s.fontFamily).toBe('Geist, sans-serif');
  });
  it('rounds ellipses and corners', () => {
    expect(nodeStyle({ id: 'e', type: 'ellipse' }, null, none, 'light').borderRadius).toBe(9999);
    expect(nodeStyle(rect({ radius: [4, 4, 4, 4] }), null, none, 'light').borderRadius).toBe(4);
    expect(nodeStyle(rect({ radius: [4, 0, 0, 2] }), null, none, 'light')).toMatchObject({
      borderTopLeftRadius: 4,
      borderBottomLeftRadius: 2,
    });
  });
  it('makes a frame with absolute children a positioning context', () => {
    expect(nodeStyle(frame({ layout: { mode: 'flex' } }), null, none, 'light', true).position).toBe('relative');
    expect(nodeStyle(frame({ layout: { mode: 'flex' } }), null, none, 'light').position).toBeUndefined();
  });
});

describe('fontFamiliesOf', () => {
  const text = (id: string, family: string): Node => ({ id, type: 'text', font: { family, size: 12, weight: 400 } });
  it('resolves tokens, takes the first family and drops generics', () => {
    const doc: Doc = {
      version: 1,
      pages: [],
      tokens: { light: {}, dark: {} },
      nodes: {
        a: text('a', 'var(--font-sans)'),
        b: text('b', "'Playfair Display', serif"),
        c: text('c', 'system-ui'),
        d: text('d', 'var(--missing)'),
        e: text('e', 'Inter'),
        f: { id: 'f', type: 'rect' },
      },
    };
    const t: TokenSet = { light: { 'font-sans': "'Inter', ui-sans-serif, sans-serif" }, dark: {} };
    expect(fontFamiliesOf(doc, t, 'light')).toEqual(['Inter', 'Playfair Display']);
  });
});
