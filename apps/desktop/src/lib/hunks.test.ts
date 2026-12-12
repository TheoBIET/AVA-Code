import { describe, expect, it } from 'vitest';

import { kindOf, lineChanges, narrow, oldLines, selectedChanges, textOf } from './hunks';

describe('lineChanges', () => {
  it('finds added, changed and deleted lines', () => {
    const a = textOf('one\ntwo\nthree\nfour\nfive\n');
    const b = textOf('one\nTWO\nthree\nfive\nsix\n');
    const changes = lineChanges(a, b);
    expect(changes).toEqual([
      { oldFrom: 1, oldTo: 2, newFrom: 1, newTo: 2 },
      { oldFrom: 3, oldTo: 4, newFrom: 3, newTo: 3 },
      { oldFrom: 5, oldTo: 5, newFrom: 4, newTo: 5 },
    ]);
    expect(changes.map(kindOf)).toEqual(['modified', 'deleted', 'added']);
    const deleted = changes[1];
    expect(deleted && oldLines(a, deleted)).toEqual(['four']);
  });

  it('reads CRLF text as the editor does', () => {
    expect(lineChanges(textOf('a\r\nb\r\n'), textOf('a\nb\n'))).toEqual([]);
  });

  it('covers a last line without a line break', () => {
    const [change] = lineChanges(textOf('a\nb'), textOf('a\nb\nc'));
    // Either the insertion past the end or the last line changed: the backend takes the line before in both cases.
    expect(change && change.newTo).toBe(3);
  });
});

describe('narrow', () => {
  const modified = { oldFrom: 4, oldTo: 7, newFrom: 4, newTo: 7 };
  it('goes line by line when both sides have as many lines', () => {
    expect(narrow(modified, 5, 6)).toEqual({ oldFrom: 5, oldTo: 6, newFrom: 5, newTo: 6 });
    expect(narrow(modified, 0, 2)).toBeNull();
  });

  it('replaces all the old lines with the selected new ones otherwise', () => {
    const grown = { oldFrom: 4, oldTo: 5, newFrom: 4, newTo: 8 };
    expect(narrow(grown, 6, 20)).toEqual({ oldFrom: 4, oldTo: 5, newFrom: 6, newTo: 8 });
  });

  it('takes a deletion whole when the selection touches where it was', () => {
    const deleted = { oldFrom: 3, oldTo: 5, newFrom: 3, newTo: 3 };
    expect(narrow(deleted, 2, 3)).toEqual(deleted);
    expect(narrow(deleted, 3, 4)).toEqual(deleted);
    expect(narrow(deleted, 5, 6)).toBeNull();
  });

  it('collects the selected parts of every change', () => {
    const changes = [modified, { oldFrom: 10, oldTo: 10, newFrom: 10, newTo: 12 }];
    expect(
      selectedChanges(changes, [
        { from: 6, to: 7 },
        { from: 11, to: 12 },
      ]),
    ).toEqual([
      { oldFrom: 6, oldTo: 7, newFrom: 6, newTo: 7 },
      { oldFrom: 10, oldTo: 10, newFrom: 11, newTo: 12 },
    ]);
  });
});
