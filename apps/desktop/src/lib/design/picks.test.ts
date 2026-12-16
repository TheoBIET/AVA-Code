import { describe, expect, test } from 'vitest';

import { pickChange, pickTarget } from './picks';
import type { Frame, Page } from './types';

const frame = (id: string, over: Partial<Frame> = {}): Frame => ({
  id,
  name: id,
  url: '/',
  x: 0,
  y: 0,
  width: 1440,
  height: 900,
  z: 1,
  ...over,
});

const page: Page = {
  id: 'p1',
  name: 'Checkout',
  sections: [{ id: 's1', name: 'Checkout · 3 variants', x: 0, y: 0, width: 6000, height: 1000 }],
  frames: [
    frame('a', { section: 's1', variant: 'A' }),
    frame('a-phone', { section: 's1', variant: 'A', twinOf: 'a', width: 390 }),
    frame('b', { section: 's1', variant: 'B' }),
    frame('loose'),
  ],
  images: [],
};

describe('picks', () => {
  test('a twin picks its main; a frame outside a section cannot be picked', () => {
    expect(pickTarget(page, 'a-phone')).toEqual({ frame: 'a', section: 's1', sectionName: 'Checkout · 3 variants' });
    expect(pickTarget(page, 'loose')).toBeNull();
    expect(pickTarget(page, 'nope')).toBeNull();
  });

  test('the star toggles: picks the frame, moves the pick, or takes it back', () => {
    expect(pickChange(page, {}, 'b')).toEqual({ op: 'setPick', section: 's1', frame: 'b' });
    expect(pickChange(page, { s1: 'b' }, 'a-phone')).toEqual({ op: 'setPick', section: 's1', frame: 'a' });
    expect(pickChange(page, { s1: 'a' }, 'a-phone')).toEqual({ op: 'setPick', section: 's1', frame: null });
    expect(pickChange(page, {}, 'loose')).toBeNull();
  });
});
