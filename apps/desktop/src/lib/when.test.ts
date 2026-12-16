import { describe, expect, it } from 'vitest';

import { parseWhen, whenHolds } from './when';

describe('whenHolds', () => {
  const editor = {
    editorTextFocus: true,
    editorHasSelection: false,
    resourceExtname: '.ts',
    editorLangId: 'typescript',
  };

  it('reads keys, negation, and, or', () => {
    expect(whenHolds('editorTextFocus', editor)).toBe(true);
    expect(whenHolds('!editorTextFocus', editor)).toBe(false);
    expect(whenHolds('editorTextFocus && !editorHasSelection', editor)).toBe(true);
    expect(whenHolds('editorHasSelection || terminalFocus', editor)).toBe(false);
    expect(whenHolds('terminalFocus || editorTextFocus && !editorReadonly', editor)).toBe(true);
  });

  it('gives && the precedence over ||, and reads parentheses', () => {
    expect(whenHolds('terminalFocus && editorTextFocus || editorTextFocus', editor)).toBe(true);
    expect(whenHolds('terminalFocus && (editorTextFocus || editorTextFocus)', editor)).toBe(false);
    expect(whenHolds('!(terminalFocus || editorHasSelection)', editor)).toBe(true);
  });

  it('compares values, quoted or not, and against true or false', () => {
    expect(whenHolds('resourceExtname == .ts', editor)).toBe(true);
    expect(whenHolds("editorLangId == 'typescript'", editor)).toBe(true);
    expect(whenHolds('resourceExtname != .ts', editor)).toBe(false);
    expect(whenHolds('editorHasSelection == false', editor)).toBe(true);
    expect(whenHolds('resourceExtname==.rs', editor)).toBe(false);
  });

  it('matches regular expressions and lists', () => {
    expect(whenHolds('resourceExtname =~ /\\.tsx?$/', editor)).toBe(true);
    expect(whenHolds('editorLangId =~ /^RUST$/i', editor)).toBe(false);
    expect(whenHolds('editorLangId in langs', { ...editor, langs: ['typescript', 'rust'] })).toBe(true);
    expect(whenHolds('editorLangId not in langs', { ...editor, langs: ['rust'] })).toBe(true);
  });

  it('treats unknown keys as unset, and an empty clause as true', () => {
    expect(whenHolds('suggestWidgetVisible', editor)).toBe(false);
    expect(whenHolds('!suggestWidgetVisible', editor)).toBe(true);
    expect(whenHolds('', editor)).toBe(true);
    expect(whenHolds(undefined, editor)).toBe(true);
  });

  it('never holds a clause it cannot parse', () => {
    expect(parseWhen('editorTextFocus &&')).toBeNull();
    expect(parseWhen('(editorTextFocus')).toBeNull();
    expect(parseWhen('a == ')).toBeNull();
    expect(whenHolds('editorTextFocus &&', editor)).toBe(false);
  });
});
