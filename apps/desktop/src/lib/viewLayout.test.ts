import { expect, test } from 'vitest';

import { arrangeViews } from './viewLayout';

test('a view added after the user saved a layout stays hidden when auto-hidden', () => {
  const slots = arrangeViews(
    ['overview', 'code', 'design'],
    { order: ['code', 'overview'], hidden: [] },
    new Set(['design']),
    'overview',
  );
  expect(slots).toEqual([
    { id: 'code', shown: true },
    { id: 'overview', shown: true },
    { id: 'design', shown: false },
  ]);
});

test('a view the user placed and showed stays shown even if auto-hidden', () => {
  const slots = arrangeViews(
    ['overview', 'design'],
    { order: ['design', 'overview'], hidden: [] },
    new Set(['design']),
    'overview',
  );
  expect(slots[0]).toEqual({ id: 'design', shown: true });
});
