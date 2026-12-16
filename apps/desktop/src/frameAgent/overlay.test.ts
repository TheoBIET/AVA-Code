import { expect, it } from 'vitest';

import { bands, labelPosition, labelText, outline } from './overlay';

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

it('bands sit outside the border box for margins and inside the borders for padding', () => {
  const b = bands(
    { x: 100, y: 50, width: 200, height: 80 },
    {
      margin: { top: 8, right: 4, bottom: 8, left: 4 },
      border: { top: 1, right: 1, bottom: 1, left: 1 },
      padding: { top: 12, right: 16, bottom: 12, left: 16 },
    },
  );
  expect(b.margin.rect).toEqual({ x: 96, y: 42, width: 208, height: 96 });
  expect(b.padding.rect).toEqual({ x: 101, y: 51, width: 198, height: 78 });
  expect(b.padding.sides).toEqual({ top: 12, right: 16, bottom: 12, left: 16 });
});

it('negative margins and NaN draw no band', () => {
  const zero = { top: 0, right: 0, bottom: 0, left: 0 };
  const b = bands(
    { x: 0, y: 0, width: 10, height: 10 },
    { margin: { top: -20, right: Number.NaN, bottom: 0, left: 0 }, border: zero, padding: zero },
  );
  expect(b.margin.sides).toEqual(zero);
  expect(b.margin.rect).toEqual({ x: 0, y: 0, width: 10, height: 10 });
});

it('the label names the component, then the tag', () => {
  expect(labelText({ tag: 'button', component: 'PayButton' })).toBe('PayButton · button');
  expect(labelText({ tag: 'section', component: null })).toBe('section');
});

it('the label goes above the box, or inside it at the top of the page', () => {
  expect(labelPosition({ x: 10, y: 40, width: 50, height: 20 }, 16)).toEqual({ left: 10, top: 24 });
  expect(labelPosition({ x: -5, y: 4, width: 50, height: 20 }, 16)).toEqual({ left: 0, top: 4 });
});
