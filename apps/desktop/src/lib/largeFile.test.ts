import { describe, expect, it } from 'vitest';

import { firstLines, plainReason } from './largeFile';

describe('plainReason', () => {
  it('takes large files and very long lines out of the usual editor', () => {
    expect(plainReason(null)).toBeNull();
    expect(plainReason('const a = 1;\n'.repeat(1000))).toBeNull();
    expect(plainReason('x\n'.repeat(3 * 1024 * 1024))).toBe('Large file');
    expect(plainReason(`a\n${'b'.repeat(60_000)}\nc`)).toBe('Very long lines');
    expect(plainReason(`a\n${'b'.repeat(60_000)}`)).toBe('Very long lines');
  });
});

describe('firstLines', () => {
  it('stops at the count, or at the end', () => {
    expect(firstLines('a\nb\nc', 2)).toEqual(['a', 'b']);
    expect(firstLines('a\nb', 5)).toEqual(['a', 'b']);
    expect(firstLines('', 5)).toEqual(['']);
  });
});
