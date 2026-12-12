import { describe, expect, it } from 'vitest';

import { locateBlocks } from './mergeEditor';

describe('locateBlocks', () => {
  it('finds each block after the one before', () => {
    const text = 'a\nx\nb\nx\nc\n';
    expect(locateBlocks(text, ['x\n', 'x\n'])).toEqual([
      { from: 2, to: 4 },
      { from: 6, to: 8 },
    ]);
  });

  it('leaves out empty blocks and ones not there', () => {
    expect(locateBlocks('a\nb\n', ['', 'zzz\n', 'b\n'])).toEqual([null, null, { from: 2, to: 4 }]);
  });
});
