import { describe, expect, it } from 'vitest';

import { mergeTokens, resolveValue } from './tokens';

const tokens = mergeTokens({ light: { primary: 'red', link: 'var(--primary)' }, dark: { primary: 'pink' } }, null);

describe('resolveValue', () => {
  it('resolves a token through the cascade', () => {
    expect(resolveValue('var(--link)', tokens, 'light')).toBe('red');
    expect(resolveValue('var(--link)', tokens, 'dark')).toBe('pink');
    expect(resolveValue('var(--missing, blue)', tokens, 'light')).toBe('blue');
  });

  it('never takes an Object.prototype key for a token', () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(resolveValue(`var(--${name})`, tokens, 'light')).toBeNull();
      expect(resolveValue(`var(--${name})`, tokens, 'dark')).toBeNull();
      expect(resolveValue(`var(--${name}, blue)`, tokens, 'dark')).toBe('blue');
    }
  });

  it('still finds a token that is named like one', () => {
    const own = mergeTokens({ light: { constructor: 'green' }, dark: {} }, null);
    expect(resolveValue('var(--constructor)', own, 'dark')).toBe('green');
  });
});
