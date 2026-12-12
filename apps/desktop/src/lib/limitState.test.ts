import { describe, expect, it } from 'vitest';

import type { AgentEvent } from './api';
import { limitHits, limitLabel, resetsOf } from './limitState';

const NOW = 1_800_000_000_000;

function event(id: number, ago: number, cwd: string, kind: string, extra: Partial<AgentEvent> = {}): AgentEvent {
  return {
    id,
    at: NOW - ago,
    projectId: 'p',
    memberId: null,
    cwd,
    runtime: 'claude',
    kind,
    detail: null,
    taskId: null,
    to: null,
    ...extra,
  };
}

describe('usage limits', () => {
  it('reads when each agent says its limit resets', () => {
    expect(resetsOf('You’ve hit your limit · resets 6pm (Europe/Paris)')).toBe('6pm (Europe/Paris)');
    expect(resetsOf('Claude usage limit reached. Your limit will reset at 5pm.')).toBe('5pm');
    expect(resetsOf("You've hit your usage limit. Upgrade to Pro or try again at 3:45 PM.")).toBe('3:45 PM');
    expect(resetsOf("You've hit your usage limit… try again in 2 hours 3 minutes.")).toBe('in 2 hours 3 minutes');
    expect(resetsOf('You’ve hit your weekly limit')).toBeNull();
  });

  it('keeps a folder limited until an agent is prompted or started there', () => {
    const limited = event(2, 30_000, '/s/keys', 'limited', {
      detail: 'You’ve hit your limit · resets 6pm',
      account: 'claude-default',
      taskId: 't2',
    });
    const events = [event(1, 60_000, '/s/keys', 'prompt'), limited, event(3, 20_000, '/s/keys', 'idle')];
    const hit = limitHits(events, NOW).get('/s/keys');
    expect(hit).toMatchObject({ agent: 'claude', account: 'claude-default', resets: '6pm', taskId: 't2' });
    expect(hit && limitLabel(hit)).toBe('Claude Code hit its usage limit · resets 6pm');
    // Newest first, as the feed keeps them: the order does not matter.
    expect(limitHits([...events].reverse(), NOW).has('/s/keys')).toBe(true);
    expect(limitHits([...events, event(4, 10_000, '/s/keys', 'started')], NOW).size).toBe(0);
    // A day later it is history.
    expect(limitHits(events, NOW + 25 * 60 * 60_000).size).toBe(0);
  });
});
