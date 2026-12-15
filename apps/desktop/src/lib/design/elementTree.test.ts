import { describe, expect, test } from 'vitest';

import { revealElement, sharpness, toggleElement, toggleFrame } from './elementTree';

describe('the elements open in the layers', () => {
  test('a frame opens with nothing open in it, and closing it forgets what was', () => {
    const open = toggleElement(toggleFrame({}, 'f1'), 'f1', 'main');
    expect(open).toEqual({ f1: ['main'] });
    expect(toggleFrame(open, 'f1')).toEqual({});
  });

  test('an element opens, then closes', () => {
    expect(toggleElement({ f1: ['main', 'nav'] }, 'f1', 'main')).toEqual({ f1: ['nav'] });
  });

  test('an element selected in the page shows in an open frame, and opens no other', () => {
    expect(revealElement({ f1: ['main'] }, 'f1', ['main', 'main > section'])).toEqual({
      f1: ['main', 'main > section'],
    });
    const closed = { f1: [] };
    expect(revealElement(closed, 'f2', ['main'])).toBe(closed);
  });
});

test('pages are drawn denser as the canvas zooms in', () => {
  expect([0.2, 1, 1.1, 2, 3, 8].map(sharpness)).toEqual([1, 1, 2, 2, 4, 4]);
});
