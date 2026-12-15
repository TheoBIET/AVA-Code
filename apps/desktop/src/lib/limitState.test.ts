import { describe, expect, it } from 'vitest';

import type { AgentEvent, LimitStop } from './api';
import { limitHits, limitLabel, resetsOf, resumesLabel, withStops } from './limitState';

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

  it('says which of them resume when the limit resets', () => {
    const limited = event(2, 30_000, '/s/keys', 'limited', { detail: 'You’ve hit your limit · resets 6pm' });
    const hits = limitHits([limited], NOW);
    const stop: LimitStop = {
      id: 's1',
      projectId: 'p',
      folder: '/s/keys',
      agent: 'claude',
      account: null,
      message: 'You’ve hit your limit · resets 6pm',
      at: NOW - 30_010,
      resetsAt: NOW + 60_000,
      waiting: false,
    };
    // Without a stop AVA keeps (a delegation's run), it can only be handed over.
    expect(withStops(hits, []).get('/s/keys')).toMatchObject({ resumable: false, resumesAt: null });
    expect(withStops(hits, [stop]).get('/s/keys')).toMatchObject({ resumable: true, resumesAt: null });
    // An older stop, of a limit since passed, says nothing of this one; nor does a stop make a hit by itself.
    expect(withStops(hits, [{ ...stop, at: NOW - 3 * 60 * 60_000 }]).get('/s/keys')?.resumable).toBe(false);
    expect(withStops(new Map(), [stop]).size).toBe(0);
    // Waiting, it shows whatever the events say.
    const waiting = { ...stop, waiting: true };
    expect(withStops(new Map(), [waiting]).get('/s/keys')).toMatchObject({ resumesAt: NOW + 60_000, resets: '6pm' });
    // With another agent stopped there and not waiting, the one that waits is said.
    const other = { ...stop, id: 's2', at: NOW - 30_000 };
    expect(withStops(hits, [waiting, other]).get('/s/keys')?.resumesAt).toBe(NOW + 60_000);
    expect(withStops(hits, [other, waiting]).get('/s/keys')?.resumesAt).toBe(NOW + 60_000);
  });

  it('says when an agent resumes', () => {
    const now = new Date(2026, 11, 15, 13, 20).getTime();
    expect(resumesLabel(new Date(2026, 11, 15, 15, 0).getTime(), now)).toBe('Resumes at 15:00');
    expect(resumesLabel(new Date(2026, 11, 16, 2, 0).getTime(), now)).toBe('Resumes tomorrow at 02:00');
    expect(resumesLabel(new Date(2026, 11, 18, 9, 0).getTime(), now)).toBe('Resumes Fri 18 Dec at 09:00');
    expect(limitLabel({ agent: 'claude', resets: '3pm', resumesAt: new Date(2026, 11, 15, 15, 0).getTime() })).toMatch(
      /^Claude Code hit its usage limit · Resumes /,
    );
  });
});
