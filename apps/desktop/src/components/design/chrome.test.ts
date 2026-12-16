import { describe, expect, test } from 'vitest';

import type { Frame, Section } from '@/lib/design/types';

import { CARD_MARGIN, placeCard, sectionChrome, TITLE_MIN, titleFit } from './chrome';

const frame = (over: Partial<Frame>): Frame => ({
  id: 'f',
  name: 'Frame',
  url: '/',
  x: 0,
  y: 0,
  width: 1440,
  height: 900,
  z: 0,
  ...over,
});

describe('titleFit', () => {
  const text = { name: 80, badge: 120, size: 100 };

  test('a tiny frame has no title row', () => {
    expect(titleFit(TITLE_MIN - 1, text, false)).toEqual({ name: false, badge: false, size: false });
  });

  test('the name comes first: no badge until the whole name fits beside it', () => {
    expect(titleFit(150, text, false)).toEqual({ name: true, badge: false, size: false });
    expect(titleFit(12 + 80 + 14 + 120, text, false)).toEqual({ name: true, badge: true, size: false });
  });

  test('the size comes last, and the star takes its room', () => {
    const all = 12 + 80 + 14 + 120 + 14 + 100;
    expect(titleFit(all, text, false).size).toBe(true);
    expect(titleFit(all, text, true).size).toBe(false);
  });
});

describe('sectionChrome', () => {
  // Two sections one above the other, 160 apart, each with a frame 64 inside: the sample canvas's layout.
  const sections: Section[] = [
    { id: 'top', name: 'Checkout · 3 variants', x: 0, y: 0, width: 2000, height: 1028 },
    { id: 'low', name: 'Live', x: 0, y: 1188, width: 2000, height: 1028 },
  ];
  const frames = [
    frame({ id: 'a', section: 'top', x: 64, y: 64 }),
    frame({ id: 'b', section: 'low', x: 64, y: 1252 }),
    frame({ id: 'b-phone', section: 'low', x: 1584, y: 1252, width: 390, height: 844 }),
  ];
  const width = () => 30;

  test('zoomed in, names sit 20 px above their sections and nothing gives way', () => {
    const { labels, hidden } = sectionChrome(sections, frames, { x: 0, y: 0, zoom: 1 }, width);
    expect(labels.get('top')).toBe(-20);
    expect(labels.get('low')).toBe(1188 - 20);
    expect(hidden.size).toBe(0);
  });

  test('zoomed out, a name stays under the section above, and the title rows in its way give way', () => {
    const zoom = 0.08;
    const { labels, hidden } = sectionChrome(sections, frames, { x: 0, y: 0, zoom }, width);
    const above = 1028 * zoom;
    expect(labels.get('low')).toBeGreaterThanOrEqual(above + 2);
    // Its frame under the name, and the phone whose row would cross into the section above.
    expect(hidden.has('b')).toBe(true);
    expect(hidden.has('b-phone')).toBe(true);
    // The top section has nothing above it.
    expect(hidden.has('a')).toBe(false);
    expect(labels.get('top')).toBe(64 * zoom - 22 - 16 - 2);
  });
});

describe('placeCard', () => {
  const viewport = { width: 1000, height: 800 };
  const card = { width: 320, height: 300 };
  const element = { width: 300, height: 50 };

  test('to the right of the pin when there is room', () => {
    expect(placeCard({ x: 400, y: 300 }, card, viewport, element)).toEqual({ x: 428, y: 288 });
  });

  test('left of the whole element, not over it', () => {
    const at = placeCard({ x: 900, y: 300 }, card, viewport, element);
    expect(at.x + card.width).toBeLessThanOrEqual(900 - element.width);
  });

  test('under the element when neither side has room', () => {
    const at = placeCard({ x: 700, y: 200 }, card, { width: 760, height: 800 }, { width: 600, height: 50 });
    expect(at.y).toBe(200 + 50 + 12);
    expect(at.x).toBeGreaterThanOrEqual(CARD_MARGIN);
  });

  test('above its pin when there is no room under it', () => {
    const at = placeCard({ x: 700, y: 600 }, card, { width: 760, height: 800 }, { width: 600, height: 150 });
    expect(at.y + card.height).toBeLessThanOrEqual(600 - 22);
  });

  test('without an element, left of the pin as before', () => {
    expect(placeCard({ x: 900, y: 300 }, card, viewport, null)).toEqual({ x: 900 - 16 - 320, y: 288 });
  });
});
