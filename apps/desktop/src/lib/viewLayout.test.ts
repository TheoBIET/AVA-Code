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

test('a new view (a project Inbox) joins a saved layout at its end, shown', () => {
  const slots = arrangeViews(
    ['overview', 'inbox', 'tasks', 'code'],
    { order: ['tasks', 'overview', 'code'], hidden: ['code'] },
    new Set<string>(),
    'overview',
  );
  expect(slots).toEqual([
    { id: 'tasks', shown: true },
    { id: 'overview', shown: true },
    { id: 'code', shown: false },
    { id: 'inbox', shown: true },
  ]);
});
