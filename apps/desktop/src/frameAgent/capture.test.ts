import { expect, it } from 'vitest';

import { cannotCapture, captureScale, copiedStyles, usedStyles } from './capture';

it('captureScale caps a huge page at 4096 px', () => {
  expect(captureScale(390, 844, 2)).toBe(2);
  expect(captureScale(1440, 20000, 2)).toBeCloseTo(4096 / 20000);
  expect(captureScale(0, 0, 2)).toBe(2);
});

it('cannotCapture explains hidden and empty elements', () => {
  expect(cannotCapture({ width: 0, height: 0, display: 'block', visibility: 'visible' })).toBe(
    'The element has no size (0×0).',
  );
  expect(cannotCapture({ width: 10, height: 10, display: 'none', visibility: 'visible' })).toBe(
    'The element is hidden.',
  );
  expect(cannotCapture({ width: 10, height: 10, display: 'block', visibility: 'hidden' })).toBe(
    'The element is hidden.',
  );
  expect(cannotCapture({ width: 10, height: 10, display: 'block', visibility: 'visible' })).toBeNull();
});

it('captureScale ignores a bad ratio', () => {
  expect(captureScale(100, 100, 0)).toBe(1);
  expect(captureScale(100, 100, Number.NaN)).toBe(1);
  expect(captureScale(100, 100, -2)).toBe(1);
});

it('copiedStyles leaves out the corner shapes, so WebKit keeps the border radius', () => {
  expect(
    copiedStyles(['border-top-left-radius', 'corner-top-left-shape', 'corner-start-start-shape', 'color']),
  ).toEqual(['border-top-left-radius', 'color']);
});

it('copiedStyles leaves out what other properties already say', () => {
  const names = ['width', 'inline-size', 'margin-top', 'margin-block-start', 'border-start-end-radius', '--brand'];
  expect(copiedStyles([...names, 'overflow-x', 'overflow-inline', 'min-inline-size', 'display'])).toEqual([
    'width',
    'margin-top',
    'overflow-x',
    'display',
  ]);
});

it('usedStyles keeps a property as soon as one element differs from a bare one', () => {
  const style = (values: Record<string, string>) => ({ getPropertyValue: (name: string) => values[name] ?? '' });
  const div = style({ margin: '0px', color: 'black', float: 'none' });
  const h2 = style({ margin: '20px', color: 'black', float: 'none' });
  expect(
    usedStyles(
      ['margin', 'color', 'float'],
      [
        [style({ margin: '0px', color: 'black', float: 'none' }), div],
        // A heading whose margin is reset: the bare one has the browser's own.
        [style({ margin: '0px', color: 'red', float: 'none' }), h2],
      ],
    ),
  ).toEqual(['margin', 'color']);
});
