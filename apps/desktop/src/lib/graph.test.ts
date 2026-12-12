import { describe, expect, it } from 'vitest';

import { graphRows } from './graph';

describe('graphRows', () => {
  it('keeps a straight history in one lane', () => {
    const rows = graphRows([
      { hash: 'c', parents: ['b'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] },
    ]);
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(rows[1]).toEqual({
      lane: 0,
      top: [{ from: 0, to: 0, color: 0 }],
      bottom: [{ from: 0, to: 0, color: 0 }],
      width: 1,
    });
    // The first commit ends its line.
    expect(rows[2]?.bottom).toEqual([]);
  });

  it('opens a lane for a merged branch and joins it at the fork', () => {
    // m merges f (a feature branch) into main; both started from a.
    const rows = graphRows([
      { hash: 'm', parents: ['b', 'f'] },
      { hash: 'f', parents: ['a'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] },
    ]);
    expect(rows.map((r) => r.lane)).toEqual([0, 1, 0, 0]);
    // The merge draws a line down to its first parent and one to the new lane.
    expect(rows[0]?.bottom).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 0, to: 1, color: 1 },
    ]);
    // b passes lane 1 by; at a, lane 1 joins lane 0.
    expect(rows[2]?.bottom).toContainEqual({ from: 1, to: 1, color: 1 });
    expect(rows[3]?.top).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 1, to: 0, color: 1 },
    ]);
  });

  it('gives a branch tip that nothing waits for a lane of its own', () => {
    const rows = graphRows([
      { hash: 'x', parents: ['a'] },
      { hash: 'y', parents: ['a'] },
      { hash: 'a', parents: [] },
    ]);
    expect(rows.map((r) => r.lane)).toEqual([0, 1, 0]);
    expect(rows[1]?.top).toEqual([{ from: 0, to: 0, color: 0 }]);
    expect(rows[2]?.width).toBe(2);
  });
});
