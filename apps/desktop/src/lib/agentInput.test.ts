import { describe, expect, it } from 'vitest';

import { hasAgentInput, interruptAgent, registerAgentInput, sendToAgent, unattendedMinutes } from './agentInput';

const minute = 60_000;

describe('unattendedMinutes', () => {
  it('waits 25 minutes of work without the user', () => {
    const now = 100 * minute;
    expect(unattendedMinutes(true, now - 24 * minute, undefined, now)).toBeNull();
    expect(unattendedMinutes(true, now - 31 * minute, undefined, now)).toBe(31);
  });

  it('counts from the last input when it is later', () => {
    const now = 100 * minute;
    expect(unattendedMinutes(true, now - 60 * minute, now - 5 * minute, now)).toBeNull();
    expect(unattendedMinutes(true, now - 60 * minute, now - 40 * minute, now)).toBe(40);
  });

  it('says nothing of an idle agent', () => {
    expect(unattendedMinutes(false, 0, undefined, 100 * minute)).toBeNull();
    expect(unattendedMinutes(true, undefined, undefined, 100 * minute)).toBeNull();
  });
});

describe('agent inputs', () => {
  it('sends to the agent last opened in a workspace', () => {
    const sent: string[] = [];
    const offA = registerAgentInput('/s/a', {
      send: (t) => sent.push(`terminal ${t}`),
      interrupt: () => sent.push('esc'),
    });
    const offB = registerAgentInput('/s/a', {
      send: (t) => sent.push(`chat ${t}`),
      interrupt: () => sent.push('stop'),
    });
    expect(sendToAgent('/s/a', 'go')).toBe(true);
    expect(interruptAgent('/s/a')).toBe(true);
    offB();
    expect(sendToAgent('/s/a', 'again')).toBe(true);
    offA();
    expect(hasAgentInput('/s/a')).toBe(false);
    expect(sendToAgent('/s/a', 'lost')).toBe(false);
    expect(sent).toEqual(['chat go', 'stop', 'terminal again']);
  });
});
