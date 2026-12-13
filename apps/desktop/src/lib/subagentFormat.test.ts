import { describe, expect, it } from 'vitest';

import type { Subagent } from './api';
import { subagentDuration, subagentTokens } from './subagentFormat';

const base: Subagent = {
  id: 'a1',
  description: 'Run the e2e suite',
  agentType: 'general-purpose',
  model: null,
  status: 'running',
  background: true,
  startedAt: '2026-12-13T10:00:00Z',
  endedAt: null,
  durationMs: null,
  tokens: null,
  toolUses: null,
  last: [],
};

describe('subagentDuration', () => {
  const now = Date.parse('2026-12-13T10:02:05Z');
  it('counts a running one up to now', () => {
    expect(subagentDuration(base, now)).toBe('2m 05s');
  });
  it('takes what the agent said it took, else its start and end', () => {
    expect(subagentDuration({ ...base, status: 'done', durationMs: 41_000 }, now)).toBe('41s');
    expect(subagentDuration({ ...base, status: 'done', endedAt: '2026-12-13T11:30:00Z' }, now)).toBe('1h 30m');
  });
  it('says nothing of a stopped one without an end', () => {
    expect(subagentDuration({ ...base, status: 'stopped' }, now)).toBeNull();
  });
});

describe('subagentTokens', () => {
  it('writes thousands short', () => {
    expect(subagentTokens(null)).toBeNull();
    expect(subagentTokens(830)).toBe('830 tokens');
    expect(subagentTokens(18_240)).toBe('18.2k tokens');
    expect(subagentTokens(241_000)).toBe('241k tokens');
  });
});
