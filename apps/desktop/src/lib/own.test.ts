import { describe, expect, it } from 'vitest';

import { own } from './own';

describe('own', () => {
  it('reads only a map’s own keys', () => {
    const map: Record<string, string> = { a: '1' };
    expect(own(map, 'a')).toBe('1');
    expect(own(map, 'constructor')).toBeUndefined();
    expect(own(map, 'toString')).toBeUndefined();
    expect(own(null, 'a')).toBeUndefined();
  });
});
