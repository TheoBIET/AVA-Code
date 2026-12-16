import { describe, expect, it } from 'vitest';

import type { ChatModel } from './api';
import { matching } from './chatModels';

const model = (value: string, name: string): ChatModel => ({ value, name, description: '', efforts: [] });

describe('matching', () => {
  const models = [
    model('halden/qwen3-coder-32b', 'Halden LLM/Qwen3 Coder 32B'),
    model('anthropic/claude-sonnet-5-5', 'Anthropic/Claude Sonnet 5.5'),
    model('openai/gpt-5.2', 'OpenAI/GPT-5.2'),
  ];

  it('keeps every model without a filter', () => {
    expect(matching(models, '  ')).toHaveLength(3);
  });

  it('finds a model by words of its name or id, in any order', () => {
    expect(matching(models, 'coder halden').map((m) => m.value)).toEqual(['halden/qwen3-coder-32b']);
    expect(matching(models, 'ANTHROPIC/').map((m) => m.value)).toEqual(['anthropic/claude-sonnet-5-5']);
    expect(matching(models, 'gemini')).toEqual([]);
  });
});
