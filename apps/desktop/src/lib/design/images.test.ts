import { describe, expect, test } from 'vitest';

import { IMAGE_MAX_WIDTH, imageName, imageSize, isImageFile, placeImages } from './images';
import type { Page } from './types';

const page: Page = {
  id: 'p1',
  name: 'Checkout',
  sections: [{ id: 's1', name: 'Refs', x: 0, y: 0, width: 4000, height: 2000 }],
  frames: [{ id: 'f1', name: 'Desktop', url: '/', x: 5000, y: 0, width: 1440, height: 900, z: 4 }],
  images: [{ id: 'i0', name: 'Old', file: '.ava/design/assets/a.png', x: 0, y: 3000, width: 10, height: 10, z: 9 }],
};

let n = 0;
const newId = () => `n${++n}`;

describe('image references', () => {
  test('imageSize keeps the natural size, capped to 1600 px wide with its ratio', () => {
    expect(imageSize({ width: 800, height: 600 })).toEqual({ width: 800, height: 600 });
    expect(imageSize({ width: 3200, height: 1000 })).toEqual({ width: IMAGE_MAX_WIDTH, height: 500 });
    expect(imageSize({ width: 3000, height: 1001 })).toEqual({ width: 1600, height: 534 });
    // An SVG without a size: a square that can be resized.
    expect(imageSize({ width: 0, height: 0 })).toEqual({ width: 400, height: 400 });
  });

  test('imageName is the file name without its extension, or "Pasted image"', () => {
    expect(imageName('moodboard.final.png')).toBe('moodboard.final');
    expect(imageName('/Users/me/Desktop/Hero shot.JPG')).toBe('Hero shot');
    expect(imageName('image.png', true)).toBe('Pasted image');
    // A file copied in Finder and pasted keeps its own name.
    expect(imageName('Hero shot.png', true)).toBe('Hero shot');
    expect(imageName(null)).toBe('Pasted image');
    expect(imageName('')).toBe('Pasted image');
    expect([...imageName(`${'x'.repeat(200)}.png`)].length).toBe(120);
  });

  test('isImageFile takes the five kinds the backend keeps', () => {
    expect(isImageFile({ name: 'a.png', type: 'image/png' })).toBe(true);
    expect(isImageFile({ name: 'a.svg', type: '' })).toBe(true);
    expect(isImageFile({ name: 'a.webp', type: 'image/webp' })).toBe(true);
    expect(isImageFile({ name: 'a.heic', type: 'image/heic' })).toBe(false);
    expect(isImageFile({ name: 'notes.txt', type: 'text/plain' })).toBe(false);
  });

  test('placeImages centres the first on the drop point, the next ones in a row to its right, on top', () => {
    const { changes, ids } = placeImages(
      page,
      [
        { file: '.ava/design/assets/1.png', name: 'one', width: 400, height: 200 },
        { file: '.ava/design/assets/2.png', name: 'two', width: 3200, height: 1600 },
      ],
      { x: 1000, y: 1000.4 },
      newId,
    );
    expect(ids).toHaveLength(2);
    expect(changes).toEqual([
      {
        op: 'addImage',
        page: 'p1',
        image: {
          id: ids[0],
          name: 'one',
          file: '.ava/design/assets/1.png',
          x: 800,
          y: 900,
          width: 400,
          height: 200,
          z: 10,
          section: 's1',
        },
      },
      {
        op: 'addImage',
        page: 'p1',
        image: {
          id: ids[1],
          name: 'two',
          file: '.ava/design/assets/2.png',
          x: 1240,
          y: 600,
          width: 1600,
          height: 800,
          z: 11,
          section: 's1',
        },
      },
    ]);
  });

  test('a locked section takes no image', () => {
    const locked: Page = { ...page, sections: page.sections.map((s) => ({ ...s, locked: true })) };
    const { changes } = placeImages(
      locked,
      [{ file: '.ava/design/assets/1.png', name: 'one', width: 100, height: 100 }],
      { x: 1000, y: 1000 },
      newId,
    );
    const [add] = changes;
    expect(add?.op === 'addImage' && add.image.section).toBeUndefined();
  });

  test('outside any section an image is loose', () => {
    const { changes } = placeImages(
      page,
      [{ file: '.ava/design/assets/1.png', name: 'one', width: 100, height: 100 }],
      { x: 9000, y: 9000 },
      newId,
    );
    const [add] = changes;
    expect(add?.op === 'addImage' && add.image.section).toBeUndefined();
  });
});
