import { describe, expect, it } from 'vitest';

import type { Delegation, Session } from './api';
import { sampleDelegations } from './sampleDelegations';
import { IDLE_MS, arrange, blocksOf, filterCounts, originOf, parseFilter, type Row, tierOf } from './sessionList';

const NOW = 10 * IDLE_MS;

function session(name: string, fields: Partial<Session> = {}): Session {
  return {
    id: name,
    name,
    path: `/s/${name}`,
    branch: name,
    base: 'main',
    createdAt: NOW - 60_000,
    taskId: null,
    agent: null,
    changes: 0,
    ahead: 0,
    behind: 0,
    lastCommit: null,
    state: 'active',
    missing: false,
    ...fields,
  };
}

const row = (s: Session, depth = 0, delegation: Delegation | null = null): Row => ({ session: s, delegation, depth });
const child: Delegation = (() => {
  const [sample] = sampleDelegations();
  if (!sample) throw new Error('no sample');
  return sample;
})();

describe('sessions list', () => {
  const look = (active: string[] = [], selected: string | null = null) => ({
    active: (r: Row) => active.includes(r.session.name),
    selected,
    now: NOW,
  });

  it('tells who started a session, old ones the user’s', () => {
    expect(originOf(session('a'))).toBe('user');
    expect(originOf(session('a', { origin: 'ci' }))).toBe('ci');
    expect(originOf(session('a', { memberId: 'm' }))).toBe('member');
    expect(originOf(session('a'), child)).toBe('delegation');
    expect(parseFilter('agents')).toBe('agents');
    expect(parseFilter('nonsense')).toBe('all');
  });

  it('keeps children with their lead', () => {
    const blocks = blocksOf([row(session('lead')), row(session('kid'), 1, child), row(session('solo'))]);
    expect(blocks.map((b) => b.rows.map((r) => r.session.name))).toEqual([['lead', 'kid'], ['solo']]);
  });

  it('puts active sessions first, then recent ones, idle and merged ones folded', () => {
    const old = NOW - 2 * IDLE_MS;
    const rows = [
      row(session('fresh', { lastCommit: { subject: '', time: NOW - 1000 } })),
      row(session('working', { createdAt: NOW - 5 * 60_000 })),
      row(session('idle', { createdAt: old })),
      row(session('merged', { state: 'merged' })),
      // Old commits, but a file changed lately: not idle.
      row(session('editing', { createdAt: old, touchedAt: NOW - 1000 })),
    ];
    const tiers = arrange(blocksOf(rows), look(['working']), 'all');
    const names = (t: keyof typeof tiers) => tiers[t].map((b) => b.lead.name);
    expect(names('active')).toEqual(['working']);
    expect(names('recent')).toEqual(['fresh', 'editing']);
    expect(names('inactive')).toEqual(['merged', 'idle']);
  });

  it('never folds the open session, nor a lead whose child works', () => {
    const idle = session('idle', { createdAt: 0 });
    expect(tierOf([row(idle)], look([], idle.path))).toBe('recent');
    const kid = session('kid', { createdAt: 0 });
    expect(tierOf([row(idle), row(kid, 1, child)], look(['kid']))).toBe('active');
  });

  it('filters by who started them', () => {
    const rows = [
      row(session('mine')),
      row(session('kid', { origin: 'delegation' }), 1, child),
      row(session('run', { origin: 'run' })),
      row(session('member', { memberId: 'm' })),
    ];
    const blocks = blocksOf(rows);
    const shown = (f: 'mine' | 'agents' | 'all') =>
      Object.values(arrange(blocks, look(), f)).flatMap((t) => t.map((b) => b.lead.name));
    expect(shown('mine')).toEqual(['mine']);
    expect(shown('agents').sort()).toEqual(['member', 'mine', 'run']);
    expect(shown('all')).toHaveLength(3);
    expect(filterCounts(rows)).toEqual({ mine: 1, agents: 3, all: 4 });
  });
});
