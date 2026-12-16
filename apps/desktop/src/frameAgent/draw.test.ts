import { expect, it } from 'vitest';

import { drawUntilStable, fingerprint } from './draw';

function drawing(pictures: number[]) {
  const d = {
    clock: 0,
    count: 0,
    draw: () => pictures[Math.min(d.count++, pictures.length - 1)] ?? 0,
    now: () => d.clock,
    wait: (ms: number) => {
      d.clock += ms;
      return Promise.resolve();
    },
  };
  return d;
}

it('draws again while images appear, then stops', async () => {
  const appearing = drawing([1, 2, 3, 4, 5, 5, 5]);
  await drawUntilStable(appearing, 3000);
  expect(appearing.count).toBe(6);
});

it('two early pictures alike are not the last word', async () => {
  const slow = drawing([1, 1, 2, 2, 2]);
  await drawUntilStable(slow, 3000);
  expect(slow.count).toBe(4);
});

it('a picture that never settles is kept as it is at the limit', async () => {
  const moving = drawing(Array.from({ length: 100 }, (_, i) => i));
  await drawUntilStable(moving, 600);
  expect(moving.clock).toBe(600);
});

it('fingerprint tells two pictures apart', () => {
  expect(fingerprint([1, 2, 3], 1)).toBe(fingerprint([1, 2, 3], 1));
  expect(fingerprint([1, 2, 3], 1)).not.toBe(fingerprint([1, 2, 4], 1));
});
