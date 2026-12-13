import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { clip, errorText, onlyChanges, throttle, withTimeout } from './util';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('clip keeps short text and marks a cut', () => {
  expect(clip('boom', 300)).toBe('boom');
  const long = clip('x'.repeat(500), 300);
  expect(long).toHaveLength(300);
  expect(long.endsWith('…')).toBe(true);
});

it('errorText reads errors and strings, and falls back for anything else', () => {
  expect(errorText(new Error('Network down'), 'f')).toBe('Network down');
  expect(errorText('plain', 'f')).toBe('plain');
  expect(errorText(new Error(''), 'f')).toBe('f');
  expect(errorText({ toString: () => 'x' }, 'f')).toBe('f');
  expect(errorText(undefined, 'f')).toBe('f');
});

it('throttle runs at once, then folds the calls of its window into one at its end', () => {
  const fn = vi.fn();
  const run = throttle(fn, 100);
  run();
  expect(fn).toHaveBeenCalledTimes(1);
  run();
  run();
  run();
  expect(fn).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(100);
  expect(fn).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(500);
  expect(fn).toHaveBeenCalledTimes(2);
  run();
  expect(fn).toHaveBeenCalledTimes(3);
});

it('withTimeout passes a result through and rejects a slow one with its message', async () => {
  await expect(withTimeout(Promise.resolve(7), 1000, 'slow')).resolves.toBe(7);
  const never = withTimeout(new Promise(() => {}), 15_000, 'The page took more than 15 s to capture.');
  vi.advanceTimersByTime(15_000);
  await expect(never).rejects.toThrow('The page took more than 15 s to capture.');
  const failed = withTimeout(Promise.reject(new Error('Image failed')), 1000, 'slow');
  await expect(failed).rejects.toThrow('Image failed');
});

it('onlyChanges passes a value on only when it differs from the last one, until reset', () => {
  const sent: unknown[] = [];
  const anchors = onlyChanges((v: Record<string, unknown>) => sent.push(v));
  anchors.send({ a: { x: 1 } });
  anchors.send({ a: { x: 1 } });
  anchors.send({ a: { x: 2 } });
  expect(sent).toEqual([{ a: { x: 1 } }, { a: { x: 2 } }]);
  // A new page (or a new list to track) wants the next one whatever it is.
  anchors.reset();
  anchors.send({ a: { x: 2 } });
  expect(sent).toHaveLength(3);
});
