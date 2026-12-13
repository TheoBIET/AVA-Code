import { describe, expect, it } from 'vitest';

import { trappedIndex } from './focusTrap';

describe('trappedIndex', () => {
  it('cycles Tab inside the dialog: past the last to the first, before the first to the last', () => {
    expect(trappedIndex(3, 2, false)).toBe(0);
    expect(trappedIndex(3, 0, true)).toBe(2);
    // Inside the list, the browser moves on its own.
    expect(trappedIndex(3, 1, false)).toBeNull();
    expect(trappedIndex(3, 1, true)).toBeNull();
    // The focus outside the list (the dialog itself): to the first, or the last going back.
    expect(trappedIndex(3, -1, false)).toBe(0);
    expect(trappedIndex(3, -1, true)).toBe(2);
    // Nothing to focus: it stays.
    expect(trappedIndex(0, -1, false)).toBeNull();
  });
});
