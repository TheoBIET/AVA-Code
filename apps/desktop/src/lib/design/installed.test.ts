import { expect, test } from 'vitest';

import { reserved, screenAreas } from './installed';

test('the bars of the screen follow the device', () => {
  expect(screenAreas(390, 844)).toEqual({ top: 47, bottom: 34 });
  expect(screenAreas(402, 874)).toEqual({ top: 59, bottom: 34 });
  expect(screenAreas(375, 667)).toEqual({ top: 20, bottom: 0 });
  expect(screenAreas(844, 390)).toEqual({ top: 0, bottom: 21 });
  expect(screenAreas(834, 1194)).toEqual({ top: 24, bottom: 20 });
  expect(screenAreas(1440, 900)).toEqual({ top: 0, bottom: 0 });
  // A phone frame made tall to show the whole page is still a phone.
  expect(screenAreas(390, 4096)).toEqual({ top: 47, bottom: 34 });
});

test('a page that covers the screen goes under the bars, another starts after them', () => {
  const areas = { top: 47, bottom: 34 };
  expect(reserved(areas, { cover: true, translucent: true })).toEqual({ top: 0, bottom: 0 });
  expect(reserved(areas, { cover: true, translucent: false })).toEqual({ top: 47, bottom: 0 });
  expect(reserved(areas, { cover: false, translucent: false })).toEqual({ top: 47, bottom: 34 });
});
