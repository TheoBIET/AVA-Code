import { describe, expect, it } from 'vitest';

import { foldChat, replayChat } from './chatRows';

describe('a chat opened again', () => {
  it('shows the model, effort and mode its transcript last noted', () => {
    const chat = replayChat([
      { type: 'ready', conversation: 'ses_1', model: 'opencode/big-pickle' },
      { type: 'settings', model: 'opencode/big-pickle' },
      { type: 'user', text: 'hi' },
      { type: 'settings', model: 'internal/llm-1', effort: 'high', mode: 'plan' },
    ]);
    expect([chat.model, chat.effort, chat.mode]).toEqual(['internal/llm-1', 'high', 'plan']);
    expect(chat.rows).toHaveLength(1);
  });

  it('takes the model an ACP agent says it runs after a change', () => {
    const chat = foldChat(replayChat([{ type: 'ready', conversation: 'c', model: 'a/one' }]), {
      type: 'models',
      models: [],
      model: 'a/two',
    });
    expect(chat.model).toBe('a/two');
  });
});
