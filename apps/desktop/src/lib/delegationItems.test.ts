import { describe, expect, it } from 'vitest';

import type { Delegation, Session } from './api';
import { delegationStats, nest } from './delegationItems';
import { sampleDelegations } from './sampleDelegations';

function session(branch: string): Session {
  return {
    id: branch,
    name: branch,
    path: `/s/${branch}`,
    branch,
    base: 'main',
    createdAt: 0,
    taskId: null,
    agent: 'claude',
    changes: 0,
    ahead: 0,
    behind: 0,
    lastCommit: null,
    state: 'active',
    missing: false,
  };
}

function child(branch: string, leadBranch: string | null, lead = 'agent'): Delegation {
  const [sample] = sampleDelegations();
  if (!sample) throw new Error('no sample');
  return { ...sample, id: branch, branch, path: `/s/${branch}`, leadBranch, lead };
}

describe('nest', () => {
  it('puts children under their lead’s session, and a child’s children under it', () => {
    const sessions = ['lead', 'a', 'other', 'b', 'grand'].map(session);
    const nested = nest(sessions, [child('a', 'lead'), child('b', 'lead'), child('grand', 'a')], 'main');
    expect(nested.rows.map((r) => [r.session.branch, r.depth])).toEqual([
      ['lead', 0],
      ['a', 1],
      ['grand', 2],
      ['b', 1],
      ['other', 0],
    ]);
    expect(nested.rows[1]?.delegation?.id).toBe('a');
  });

  it('groups children of Home’s lead, and puts the folder’s under it', () => {
    const sessions = ['x', 'y', 'z'].map(session);
    const nested = nest(sessions, [child('x', null, 'lead'), child('y', 'main', 'orchestrator')], 'main');
    expect(nested.orphans.map((g) => [g.lead, g.children.map((c) => c.session.branch)])).toEqual([['lead', ['x']]]);
    expect(nested.underFolder.map((c) => c.session.branch)).toEqual(['y']);
    expect(nested.rows.map((r) => r.session.branch)).toEqual(['z']);
  });
});

describe('delegationStats', () => {
  it('counts the done rate over passed and failed, and the median time', () => {
    const stats = delegationStats(sampleDelegations());
    expect(stats.total).toBe(8);
    expect(stats.live).toBe(1);
    expect([stats.passed, stats.failed]).toEqual([4, 2]);
    expect(stats.doneRate).toBeCloseTo(4 / 6);
    expect(stats.medianSeconds).toBeGreaterThan(0);
    expect(delegationStats([]).doneRate).toBeNull();
  });
});
