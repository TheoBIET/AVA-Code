import { describe, expect, it } from 'vitest';

import { googleFontsUrl } from './fonts';

describe('googleFontsUrl', () => {
  it('asks for the usual weights, or the family plain', () => {
    expect(googleFontsUrl('Inter Tight', true)).toBe(
      'https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700&display=swap',
    );
    expect(googleFontsUrl('Pacifico', false)).toBe('https://fonts.googleapis.com/css2?family=Pacifico&display=swap');
  });
});
