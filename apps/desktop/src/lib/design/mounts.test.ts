import { describe, expect, test } from 'vitest';

import { planMounts, TaskQueue } from './mounts';

const set = (...ids: string[]) => new Set(ids);

describe('planMounts', () => {
  test('mounts wanted frames while there is room, in the order they are wanted', () => {
    const plan = planMounts(set('a'), set('a', 'b', 'c', 'd'), set(), 3);
    expect(plan).toEqual({ mount: ['b', 'c'], retire: [], revive: [], drop: [] });
  });

  test('retires what is no longer wanted and waits for the room it frees', () => {
    const plan = planMounts(set('a', 'b', 'c'), set('c', 'd', 'e'), set(), 3);
    expect(plan.retire).toEqual(['a', 'b']);
    // a and b still hold their iframes while they are captured: no room yet.
    expect(plan.mount).toEqual([]);
  });

  test('a retiring frame wanted again is revived, not retired twice', () => {
    const plan = planMounts(set('a', 'b'), set('a', 'c'), set('a', 'b'), 2);
    // b's capture has not started and c waits for room: b goes at once.
    expect(plan).toEqual({ mount: [], retire: [], revive: ['a'], drop: ['b'] });
  });

  test('frames waiting for room let go the retiring ones whose capture has not started', () => {
    // a and b are on their way out; c to h are wanted; a's capture runs.
    const plan = planMounts(
      set('a', 'b', 'c', 'd', 'e', 'f'),
      set('c', 'd', 'e', 'f', 'g', 'h'),
      set('a', 'b'),
      6,
      set('a'),
    );
    expect(plan.drop).toEqual(['b']);
    // Only as many as are needed.
    const one = planMounts(set('a', 'b', 'c'), set('c', 'd'), set('a', 'b'), 3);
    expect(one.drop).toEqual(['a']);
    // With room enough, they are captured as before.
    expect(planMounts(set('a', 'b'), set('c'), set('a', 'b'), 6).drop).toEqual([]);
  });

  test('never more than max, even when more are mounted than allowed', () => {
    expect(planMounts(set('a', 'b', 'c'), set('a', 'b', 'c', 'd'), set(), 2).mount).toEqual([]);
  });
});

describe('TaskQueue', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test('runs one task at a time, in order', async () => {
    const queue = new TaskQueue(1);
    const log: string[] = [];
    let release = () => {};
    const first = queue.add('a', () => {
      log.push('a start');
      return new Promise<void>((r) => (release = r));
    });
    const second = queue.add('b', async () => {
      log.push('b');
    });
    await tick();
    expect(log).toEqual(['a start']);
    release();
    await first;
    await second;
    expect(log).toEqual(['a start', 'b']);
  });

  test('a cancelled task waiting never runs; a running one is aborted and frees the slot', async () => {
    const queue = new TaskQueue(1);
    const log: string[] = [];
    const seen: { signal?: AbortSignal } = {};
    const running = queue.add('a', (s) => {
      seen.signal = s;
      return new Promise<void>(() => {});
    });
    const waiting = queue.add('b', async () => {
      log.push('b');
    });
    const third = queue.add('c', async () => {
      log.push('c');
    });
    expect(queue.has('b')).toBe(true);
    queue.cancel('b');
    expect(queue.has('b')).toBe(false);
    await waiting;
    queue.cancel('a');
    await running;
    expect(seen.signal?.aborted).toBe(true);
    await third;
    expect(log).toEqual(['c']);
  });

  test('a failing task does not stop the queue', async () => {
    const queue = new TaskQueue(1);
    const failed = queue.add('a', async () => {
      throw new Error('no');
    });
    const ok = queue.add('b', async () => {});
    await expect(failed).resolves.toBeUndefined();
    await expect(ok).resolves.toBeUndefined();
  });
});
