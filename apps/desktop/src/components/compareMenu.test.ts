import { describe, expect, it } from 'vitest';

import { compareMenu } from './compareMenu';
import type { MenuItem } from './Overlay';

const label = (item: MenuItem) => (item === 'separator' ? item : item.label);

describe('compareMenu', () => {
  it('compares the file selected first with another, the first on the left', () => {
    const pairs: string[][] = [];
    const menu = (root: string, path: string) =>
      compareMenu(root, { path, dir: false }, [path], (left, right) => pairs.push([left, right]));
    const first = menu('/p', 'src/a.ts');
    expect(first.map(label)).toEqual(['Select for compare']);
    const select = first[0];
    if (select && select !== 'separator') select.onSelect?.();
    expect(menu('/p', 'src/a.ts').map(label)).toEqual(['Select for compare']);
    expect(menu('/other', 'src/b.ts').map(label)).toEqual(['Select for compare']);
    const second = menu('/p', 'src/b.ts');
    expect(second.map(label)).toEqual(['Compare with a.ts', 'Select for compare']);
    const compare = second[0];
    if (compare && compare !== 'separator') compare.onSelect?.();
    expect(pairs).toEqual([['src/a.ts', 'src/b.ts']]);
  });

  it('compares exactly two files picked together, and no folder', () => {
    const menu = (selected: string[], dir = false) => compareMenu('/q', { path: 'a', dir }, selected, () => {});
    expect(menu(['a', 'b']).map(label)).toEqual(['Compare the two files']);
    expect(menu(['a', 'b', 'c'])).toEqual([]);
    expect(menu(['a'], true)).toEqual([]);
  });
});
