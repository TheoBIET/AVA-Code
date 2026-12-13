import { describe, expect, test } from 'vitest';

import { menuStep } from './menuNav';

describe('menuStep', () => {
  test('arrows move and wrap; from nowhere, down is the first and up the last', () => {
    expect(menuStep(0, 4, 'ArrowDown')).toBe(1);
    expect(menuStep(3, 4, 'ArrowDown')).toBe(0);
    expect(menuStep(0, 4, 'ArrowUp')).toBe(3);
    expect(menuStep(-1, 4, 'ArrowDown')).toBe(0);
    expect(menuStep(-1, 4, 'ArrowUp')).toBe(3);
  });

  test('Home and End jump to the ends; other keys and empty menus move nothing', () => {
    expect(menuStep(2, 4, 'Home')).toBe(0);
    expect(menuStep(1, 4, 'End')).toBe(3);
    expect(menuStep(1, 4, 'Enter')).toBeNull();
    expect(menuStep(-1, 0, 'ArrowDown')).toBeNull();
  });
});
