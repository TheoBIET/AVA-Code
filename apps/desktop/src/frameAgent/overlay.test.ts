import { expect, it } from 'vitest';

import { outline } from './overlay';

it('the outline stays one screen pixel at any zoom', () => {
  expect(outline({ x: 10, y: 20, width: 100, height: 40 }, 0.25).border).toBe(4);
  expect(outline({ x: 10, y: 20, width: 100, height: 40 }, 2).border).toBe(0.5);
});

it('the outline keeps the rect', () => {
  expect(outline({ x: 10, y: 20, width: 100, height: 40 }, 1)).toEqual({
    left: 10,
    top: 20,
    width: 100,
    height: 40,
    border: 1,
  });
});

it('a bad zoom falls back to 1', () => {
  expect(outline({ x: 0, y: 0, width: 1, height: 1 }, 0).border).toBe(1);
});
