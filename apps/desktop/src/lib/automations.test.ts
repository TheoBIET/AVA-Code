import { describe, expect, it } from 'vitest';

import { describeTrigger, nextAfter, runDuration, whenLabel } from './automations';

/** Saturday 12 December 2026, 10:00 local time. */
const saturday = new Date(2026, 11, 12, 10, 0);

describe('nextAfter', () => {
  it('finds the next daily time, strictly after', () => {
    expect(nextAfter({ kind: 'daily', at: '03:00' }, saturday)).toEqual(new Date(2026, 11, 13, 3, 0));
    expect(nextAfter({ kind: 'daily', at: '10:30' }, saturday)).toEqual(new Date(2026, 11, 12, 10, 30));
    expect(nextAfter({ kind: 'daily', at: '10:00' }, saturday)).toEqual(new Date(2026, 11, 13, 10, 0));
    expect(nextAfter({ kind: 'daily', at: '3am' }, saturday)).toBeNull();
  });

  it('counts weekdays from Monday, as the backend does', () => {
    expect(nextAfter({ kind: 'weekly', at: '07:30', days: [0, 1, 2, 3, 4] }, saturday)).toEqual(
      new Date(2026, 11, 14, 7, 30),
    );
    expect(nextAfter({ kind: 'weekly', at: '09:00', days: [5] }, saturday)).toEqual(new Date(2026, 11, 19, 9, 0));
    expect(nextAfter({ kind: 'weekly', at: '09:00', days: [] }, saturday)).toBeNull();
  });

  it('adds hours, and has nothing for board events', () => {
    expect(nextAfter({ kind: 'every', hours: 6 }, saturday)).toEqual(new Date(2026, 11, 12, 16, 0));
    expect(nextAfter({ kind: 'pullRequest' }, saturday)).toBeNull();
  });
});

describe('words', () => {
  it('describes triggers', () => {
    expect(describeTrigger({ kind: 'weekly', at: '07:30', days: [4, 0, 1, 2, 3] })).toBe('Weekdays at 07:30');
    expect(describeTrigger({ kind: 'weekly', at: '16:00', days: [4] })).toBe('Fri at 16:00');
    expect(describeTrigger({ kind: 'taskEnters', status: 'inReview' })).toBe('When a task enters In review');
    expect(describeTrigger({ kind: 'taskCreated', tag: 'bug' })).toBe('When a task tagged “bug” is created');
    expect(describeTrigger({ kind: 'every', hours: 1 })).toBe('Every hour');
  });

  it('says when, and for how long', () => {
    const now = saturday.getTime();
    expect(whenLabel(now + 20 * 60_000, now)).toBe('in 20 min');
    expect(whenLabel(new Date(2026, 11, 13, 3, 0).getTime(), now)).toBe('tomorrow at 03:00');
    expect(runDuration({ startedAt: now - 5 * 60_000, endedAt: null }, now)).toBe('5m');
    expect(runDuration({ startedAt: null, endedAt: null }, now)).toBeNull();
  });
});
