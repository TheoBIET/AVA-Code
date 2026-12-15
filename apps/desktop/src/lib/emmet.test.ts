import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { EditorState } from '@codemirror/state';
import * as emmet from 'emmet';
import { describe, expect, it } from 'vitest';

import { abbreviationAt } from './emmet';

const tsx = await LanguageDescription.matchFilename(languages, 'a.tsx')?.load();

/** The abbreviation at `|` of a file. */
function at(source: string, language: string) {
  const pos = source.indexOf('|');
  const doc = source.slice(0, pos) + source.slice(pos + 1);
  const jsx = language.endsWith('react') ? tsx : undefined;
  return abbreviationAt(emmet, EditorState.create({ doc, extensions: jsx ?? [] }), pos, language);
}
const text = (source: string, language: string) => at(source, language)?.text ?? null;

describe('Emmet in markup', () => {
  it('expands abbreviations, with tab stops', () => {
    expect(at('<body>\n  ul>li*2|', 'html')).toMatchObject({
      text: 'ul>li*2',
      word: false,
      snippet: '<ul>\n\t<li>${1}</li>\n\t<li>${2}</li>\n</ul>',
    });
    expect(text('.card>h2{Hi|}', 'html')).toBe('.card>h2{Hi}');
    expect(text('!|', 'html')).toBe('!');
    expect(at('p{$5 $|}', 'html')?.snippet).not.toContain('$5');
  });
  it('offers a tag alone as an ordinary word, and no other word', () => {
    expect(at('<div>main|', 'html')).toMatchObject({ text: 'main', word: true });
    expect(text('hello|', 'html')).toBeNull();
    expect(text('In the main|', 'html')).toBeNull();
  });
  it('leaves prose alone', () => {
    for (const line of ['see p.4|', 'e.g|', 'the end.Next|', 'version 2.0|', 'i.e|.', 'ul>|', 'p.|']) {
      expect(text(line, 'html'), line).toBeNull();
    }
  });
  it('stays out of tags, scripts, comments and PHP', () => {
    expect(text('<div p.a|', 'html')).toBeNull();
    expect(text('<!-- ul>li|', 'html')).toBeNull();
    expect(text('<script>ul>li|', 'html')).toBeNull();
    expect(text('<?php ul>li|', 'php')).toBeNull();
    expect(text('<?php a(); ?>\nul>li|', 'php')).toBe('ul>li');
    expect(text('<template>\n  ul>li|', 'vue')).toBe('ul>li');
    expect(text('<p>{a.b|', 'svelte')).toBeNull();
    expect(text('ul>li|', 'typescript')).toBeNull();
  });
});

describe('Emmet in JSX', () => {
  const inside = (body: string) =>
    `export function A({ p }) {\n  return (\n    <div>\n      ${body}\n    </div>\n  );\n}`;
  it('expands among an element’s children, as JSX', () => {
    expect(at(inside('p.lead|'), 'typescriptreact')?.snippet).toBe('<p className="lead">${1}</p>');
    expect(text(inside('ul>li*3|'), 'typescriptreact')).toBe('ul>li*3');
  });
  it('expands first in the parentheses of a return', () => {
    expect(text('const A = () => {\n  return (\n    ul.list|\n  );\n};', 'typescriptreact')).toBe('ul.list');
  });
  it('stays out of code, strings, comments and expressions', () => {
    for (const body of ['{p.name|}', '{/* ul>li| */}', '<a title="ul>li|" />', '<a b.c| />']) {
      expect(text(inside(body), 'typescriptreact'), body).toBeNull();
    }
    for (const code of [
      'const a = p.name|',
      'return input.value|',
      '// ul>li|',
      "const a = 'ul>li|'",
      'call(\n  p.name|)',
    ]) {
      expect(text(code, 'typescriptreact'), code).toBeNull();
    }
    expect(text('items.map((p) => (\n  p.name|\n))', 'typescriptreact')).toBeNull();
  });
});

describe('Emmet in stylesheets', () => {
  it('expands where a declaration is', () => {
    expect(at('.a { m10|', 'css')).toMatchObject({ snippet: 'margin: 10px;', word: false });
    expect(at('.a { df|', 'css')).toMatchObject({ snippet: 'display: flex;', word: false });
    expect(at('.a { d:n|', 'scss')?.snippet).toBe('display: none;');
    expect(text('<style lang="less">\n.a { p10-20|', 'vue')).toBe('p10-20');
  });
  it('puts what may be a property’s name after the others, and leaves what it does not know', () => {
    expect(at('.a { pos|', 'css')?.word).toBe(true);
    for (const css of [
      '.a { color|',
      '.a { div|',
      '.a { a:hover|',
      '.a { color:red|',
      '.a { --x|',
      '.a { $m|',
      '.a { &:h|',
    ]) {
      expect(text(css, 'scss'), css).toBeNull();
    }
  });
  it('stays out of values and selectors', () => {
    expect(text('.a { margin: m10|', 'css')).toBeNull();
    expect(text('m10|', 'css')).toBeNull();
  });
});
