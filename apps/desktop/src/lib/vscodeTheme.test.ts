import { describe, expect, it } from 'vitest';

import type { VsCodeTheme } from './api';
import { luminance, ruleFor, schemeOf, themeSwatch, themeTokens } from './vscodeTheme';

const nightOwl: VsCodeTheme = {
  id: 'night-owl',
  name: 'Night Owl',
  type: 'dark',
  source: '/x/night-owl.json',
  colors: {
    'editor.background': '#011627',
    'editor.foreground': '#d6deeb',
    'editor.selectionBackground': '#1d3b53',
    'editorLineNumber.foreground': '#4b6479',
    'sideBar.background': '#011627',
    'list.hoverBackground': '#011627',
    'button.background': '#7e57c2cc',
    'panel.border': '#5f7e97',
  },
  tokenColors: [
    { settings: { foreground: '#d6deeb', background: '#011627' } },
    { scope: 'comment', settings: { foreground: '#637777', fontStyle: 'italic' } },
    { scope: ['keyword', 'storage.type'], settings: { foreground: '#c792ea' } },
    { scope: 'keyword.control', settings: { foreground: '#ff00ff' } },
    { scope: 'string, string.quoted', settings: { foreground: '#ecc48d' } },
    { scope: 'meta.tag string.quoted', settings: { foreground: '#000000' } },
    { scope: 'entity.name.function', settings: { fontStyle: 'italic' } },
    { scope: 'entity.name.function', settings: { foreground: '#82aaff' } },
    { scope: 'entity.name.tag', settings: { foreground: '#caece6' } },
  ],
};

describe('ruleFor', () => {
  it('picks the most specific selector, then the latest', () => {
    expect(ruleFor(nightOwl.tokenColors, 'keyword.control.flow', 'foreground')).toBe('#ff00ff');
    expect(ruleFor(nightOwl.tokenColors, 'keyword.operator', 'foreground')).toBe('#c792ea');
    expect(ruleFor(nightOwl.tokenColors, 'storage.type.function', 'foreground')).toBe('#c792ea');
    expect(ruleFor(nightOwl.tokenColors, 'string.quoted.double', 'foreground')).toBe('#ecc48d');
    expect(ruleFor(nightOwl.tokenColors, 'variable.other', 'foreground')).toBeUndefined();
  });

  it('reads colours and font styles from different rules', () => {
    expect(ruleFor(nightOwl.tokenColors, 'entity.name.function', 'foreground')).toBe('#82aaff');
    expect(ruleFor(nightOwl.tokenColors, 'entity.name.function', 'fontStyle')).toBe('italic');
  });
});

describe('themeTokens', () => {
  it('maps workbench colours to AVA’s tokens', () => {
    const { scheme, vars } = themeTokens(nightOwl);
    expect(scheme).toBe('dark');
    expect(vars['--ava-panel']).toBe('#011627');
    expect(vars['--ava-fg']).toBe('#d6deeb');
    expect(vars['--ava-window']).toBe('#011627');
    expect(vars['--ava-accent']).toBe('#7e57c2cc');
    expect(vars['--ava-border']).toBe('#5f7e97');
    expect(vars['--ava-editor-selection']).toBe('#1d3b53');
    expect(vars['--ava-editor-gutter']).toBe('#4b6479');
    expect(vars['color-scheme']).toBe('dark');
  });

  it('never takes a hover the colour of the background, and derives what is missing', () => {
    const { vars } = themeTokens(nightOwl);
    expect(vars['--ava-hover']).toBe('color-mix(in oklab, #d6deeb 6%, transparent)');
    expect(vars['--ava-muted']).toBe('color-mix(in oklab, #d6deeb 72%, #011627)');
    expect(vars['--ava-danger']).toBe('#ff7a72');
  });

  it('maps token colours to the syntax tokens', () => {
    const { vars } = themeTokens(nightOwl);
    expect(vars['--ava-syntax-keyword']).toBe('#ff00ff');
    expect(vars['--ava-syntax-string']).toBe('#ecc48d');
    expect(vars['--ava-syntax-comment']).toBe('#637777');
    expect(vars['--ava-syntax-comment-style']).toBe('italic');
    expect(vars['--ava-syntax-function']).toBe('#82aaff');
    expect(vars['--ava-syntax-tag']).toBe('#caece6');
    expect(vars['--ava-syntax-operator']).toBe('#c792ea');
    // Nothing for variables: the text colour.
    expect(vars['--ava-syntax-variable']).toBe('#d6deeb');
  });

  it('takes a theme without colours from its token defaults', () => {
    const { vars } = themeTokens({
      ...nightOwl,
      colors: {},
      tokenColors: [{ settings: { foreground: '#333333', background: '#fafafa' } }],
      type: '',
    });
    expect(vars['--ava-panel']).toBe('#fafafa');
    expect(vars['--ava-fg']).toBe('#333333');
  });
});

describe('schemeOf', () => {
  it('reads the type, else the background’s luminance', () => {
    expect(schemeOf({ type: 'light', colors: {} })).toBe('light');
    expect(schemeOf({ type: '', colors: { 'editor.background': '#fdf6e3' } })).toBe('light');
    expect(schemeOf({ type: '', colors: { 'editor.background': '#282a36' } })).toBe('dark');
    expect(luminance('#fff')).toBeCloseTo(1);
    expect(luminance('red')).toBeNull();
  });

  it('gives a card its ground, text and accent', () => {
    expect(themeSwatch(nightOwl)).toEqual(['#011627', '#d6deeb', '#7e57c2cc']);
  });
});
