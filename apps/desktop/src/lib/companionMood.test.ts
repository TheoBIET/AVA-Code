import { describe, expect, it } from 'vitest';

import type { AgentEvent, MemberState } from './api';
import { companionMood } from './companionMood';
import type { SessionState } from './sessionActivity';

const NOW = 10 * 60 * 60_000;
const event = (minutesAgo: number, kind = 'waiting'): AgentEvent => ({
  id: 1,
  at: NOW - minutesAgo * 60_000,
  projectId: 'p',
  memberId: 'm',
  cwd: null,
  runtime: 'claude',
  kind,
  detail: null,
  taskId: null,
  to: null,
});
const member = (state: MemberState['state'], minutesAgo: number, running = 1): MemberState => ({
  state,
  last: event(minutesAgo),
  running,
});
const none = new Map<string, SessionState>();

describe('companionMood', () => {
  it('needs you for a fresh call from a running member', () => {
    expect(companionMood({ m: member('waiting', 2) }, none, NOW)).toBe('waiting');
  });
  it('lets go of an old call, a blocked member and one no agent runs', () => {
    expect(companionMood({ m: member('waiting', 40) }, none, NOW)).not.toBe('waiting');
    expect(companionMood({ m: member('blocked', 1) }, none, NOW)).not.toBe('waiting');
    expect(companionMood({ m: member('waiting', 1, 0) }, none, NOW)).not.toBe('waiting');
  });
  it('needs you while a chat asks', () => {
    const asking = new Map<string, SessionState>([['/w', { working: false, news: false, asking: 'claude' }]]);
    expect(companionMood({}, asking, NOW)).toBe('waiting');
  });
  it('naps after a long quiet', () => {
    expect(companionMood({ m: member('idle', 45) }, none, NOW)).toBe('sleeping');
    expect(companionMood({ m: member('idle', 5) }, none, NOW)).toBe('idle');
  });
});
