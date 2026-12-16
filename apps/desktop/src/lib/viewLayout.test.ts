import { expect, test } from 'vitest';

import { addonsShown, arrangeViews, arrangeWithAddons, landingView, layoutOf } from './viewLayout';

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

test('only the add-ons added are listed, always shown; the core views keep their layout', () => {
  const slots = arrangeWithAddons(
    ['overview', 'tasks', 'railway', 'design', 'memory'],
    { order: ['tasks', 'overview', 'memory'], hidden: ['tasks', 'memory'] },
    new Set(['railway', 'design', 'memory']),
    new Set(['memory', 'design']),
    'overview',
  );
  expect(slots).toEqual([
    { id: 'tasks', shown: false },
    { id: 'overview', shown: true },
    { id: 'memory', shown: true },
    { id: 'design', shown: true },
  ]);
  // Saved again, no add-on is hidden: it is added or not.
  expect(layoutOf(slots)).toEqual({ order: ['tasks', 'overview', 'memory', 'design'], hidden: ['tasks'] });
});

test('a project from before add-ons keeps the ones it listed', () => {
  const all = ['overview', 'tasks', 'design', 'railway', 'memory'];
  const addons = new Set(['design', 'railway', 'memory']);
  // No layout: what hid itself (Design, Railway not linked) stays out.
  expect(addonsShown(all, null, new Set(['design', 'railway']), addons, 'overview')).toEqual(['memory']);
  // A layout that showed Design and hid Memory.
  expect(
    addonsShown(
      all,
      { order: ['overview', 'design', 'memory'], hidden: ['memory'] },
      new Set(['design', 'railway']),
      addons,
      'overview',
    ),
  ).toEqual(['design']);
});

test('switching to a place without the open add-on lands on its fallback', () => {
  const addons = new Set(['memory', 'railway']);
  expect(landingView([], addons, 'memory', 'overview')).toBe('overview');
  expect(landingView(['memory'], addons, 'memory', 'overview')).toBe('memory');
  // A core view stays open, and a place from before add-ons keeps any view, as it did.
  expect(landingView([], addons, 'tasks', 'overview')).toBe('tasks');
  expect(landingView(null, addons, 'memory', 'overview')).toBe('memory');
  expect(landingView(undefined, addons, 'railway', 'overview')).toBe('railway');
});
