import { describe, expect, it } from 'vitest';

import { lineDiff, parseConflicts, resolveAll, resolveConflict } from './conflicts';

const merge = `import { a } from './a';
<<<<<<< HEAD
const total = 1;
=======
const total = 2;
>>>>>>> feature/tax
export { total };
`;

const diff3 = `start
<<<<<<< ours
mine
||||||| merged common ancestors
base
=======
theirs
>>>>>>> theirs
end`;

describe('parseConflicts', () => {
  it('reads a conflict and its labels', () => {
    const [c] = parseConflicts(merge);
    expect(c).toBeDefined();
    if (!c) return;
    expect(merge.slice(c.current.from, c.current.to)).toBe('const total = 1;\n');
    expect(merge.slice(c.incoming.from, c.incoming.to)).toBe('const total = 2;\n');
    expect([c.current.label, c.incoming.label, c.base]).toEqual(['HEAD', 'feature/tax', null]);
    expect(merge.slice(c.from, c.to)).toMatch(/^<<<<<<< HEAD[\s\S]*>>>>>>> feature\/tax\n$/);
    expect(c.markers).toHaveLength(3);
  });

  it('reads diff3 style, with its base', () => {
    const [c] = parseConflicts(diff3);
    if (!c?.base) throw new Error('no base');
    expect(diff3.slice(c.base.from, c.base.to)).toBe('base\n');
    expect(c.base.label).toBe('merged common ancestors');
    expect(diff3.slice(c.current.from, c.current.to)).toBe('mine\n');
    expect(diff3.slice(c.incoming.from, c.incoming.to)).toBe('theirs\n');
    expect(c.markers).toHaveLength(4);
  });

  it('handles empty sides and several conflicts', () => {
    const text = '<<<<<<< HEAD\n=======\nadded\n>>>>>>> b\nmiddle\n<<<<<<< HEAD\nkept\n=======\n>>>>>>> b\n';
    const found = parseConflicts(text);
    expect(found).toHaveLength(2);
    expect(found.map((c) => text.slice(c.current.from, c.current.to))).toEqual(['', 'kept\n']);
    expect(found.map((c) => text.slice(c.incoming.from, c.incoming.to))).toEqual(['added\n', '']);
  });

  it('skips what only looks like a conflict', () => {
    // Longer markers (an inner merge's), markers not at the line's start, a separator alone, an unclosed one.
    expect(parseConflicts('<<<<<<<< x\n========\n>>>>>>>> y\n')).toEqual([]);
    expect(parseConflicts(' <<<<<<< a\n=======\n>>>>>>> b\n')).toEqual([]);
    expect(parseConflicts('=======\ntext\n>>>>>>> b\n')).toEqual([]);
    expect(parseConflicts('<<<<<<< a\none\n=======\ntwo\n')).toEqual([]);
    expect(parseConflicts('a <<<<<<< b')).toEqual([]);
  });

  it('starts over at a start marker inside an unfinished conflict', () => {
    const text = '<<<<<<< broken\nx\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> b\n';
    const found = parseConflicts(text);
    expect(found).toHaveLength(1);
    expect(found[0]?.current.label).toBe('HEAD');
    expect(text.slice(0, found[0]?.from)).toBe('<<<<<<< broken\nx\n');
  });

  it('keeps nested markers of an inner merge inside a side', () => {
    const text = '<<<<<<< HEAD\na\n<<<<<<<< inner\nb\n>>>>>>>> inner\n=======\nc\n>>>>>>> x\n';
    const [c] = parseConflicts(text);
    expect(c && text.slice(c.current.from, c.current.to)).toBe('a\n<<<<<<<< inner\nb\n>>>>>>>> inner\n');
  });

  it('reads CRLF files', () => {
    const text = 'x\r\n<<<<<<< HEAD\r\none\r\n=======\r\ntwo\r\n>>>>>>> b\r\n';
    const [c] = parseConflicts(text);
    expect(c && text.slice(c.incoming.from, c.incoming.to)).toBe('two\r\n');
  });
});

describe('resolving', () => {
  it('keeps a side, both, or the base', () => {
    const [c] = parseConflicts(merge);
    if (!c) throw new Error('no conflict');
    expect(resolveConflict(merge, c, 'current')).toBe(
      "import { a } from './a';\nconst total = 1;\nexport { total };\n",
    );
    expect(resolveConflict(merge, c, 'incoming')).toContain('const total = 2;\nexport');
    expect(resolveConflict(merge, c, 'both')).toContain('const total = 1;\nconst total = 2;\nexport');
    const [d] = parseConflicts(diff3);
    if (!d) throw new Error('no conflict');
    // The file ended without a line break: it still does.
    expect(resolveConflict(diff3, d, 'base')).toBe('start\nbase\nend');
  });

  it('resolves every conflict at once', () => {
    const text = '<<<<<<< HEAD\n1\n=======\n2\n>>>>>>> b\n-\n<<<<<<< HEAD\n3\n=======\n4\n>>>>>>> b\n';
    expect(resolveAll(text, 'incoming')).toBe('2\n-\n4\n');
  });

  it('a conflict at the end of a file with no final line break', () => {
    const text = 'a\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> b';
    const [c] = parseConflicts(text);
    if (!c) throw new Error('no conflict');
    expect(resolveConflict(text, c, 'current')).toBe('a\nx');
  });
});

describe('lineDiff', () => {
  it('lists kept, removed and added lines', () => {
    expect(lineDiff('a\nb\nc\n', 'a\nc\nd\n')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
    expect(lineDiff('', 'x\n')).toEqual([{ kind: 'added', text: 'x' }]);
  });
});
