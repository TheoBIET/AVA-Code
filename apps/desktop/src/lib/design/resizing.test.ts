import { expect, test } from 'vitest';

import { draggedSize, type ResizeTarget, resizeTarget, setResizeTarget } from './resizing';

test('a drag on screen is a size in the page at the zoom', () => {
  expect(draggedSize(200, 50, 0.5)).toBe(300);
  expect(draggedSize(200, 7, 2)).toBe(204);
  expect(draggedSize(10, -100, 1)).toBe(1);
});

test('a panel forgets only the target it set', () => {
  const a: ResizeTarget = { frameId: 'f', path: 'a', preview: () => {}, resize: () => {} };
  const b = { ...a, path: 'b' };
  setResizeTarget(a);
  setResizeTarget(b);
  setResizeTarget(null, a);
  expect(resizeTarget()).toBe(b);
  setResizeTarget(null, b);
  expect(resizeTarget()).toBeNull();
});
