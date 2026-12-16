import { describe, expect, it } from 'vitest';

import type { Member } from './api';
import { DEFAULT_RUNTIME_KEY, defaultRuntime, modelKey, runtimeOf } from './memberRuntime';
import { sampleBots } from './sampleWorkforce';
import { agentArgs, modeFor, sessionAgent } from './sessionAgent';

const member = (runtime: Member['runtime'] = null): Member => ({
  id: 'm-arch',
  botId: 'bot-arch',
  runtime,
  model: null,
  instructions: '',
  autonomy: 'edits',
  enabled: true,
  createdAt: 0,
});

// Halden's architect: on OpenCode first, with the model Halden serves itself.
const bot = sampleBots().find((b) => b.id === 'bot-arch') ?? null;
const project = (settings: Record<string, unknown> = {}) => ({ settings });

describe('OpenCode and Kilo as runtimes', () => {
  it('opens a session on OpenCode or Kilo when settings say so', () => {
    expect(sessionAgent('opencode')).toBe('opencode');
    expect(sessionAgent('kilo')).toBe('kilo');
    expect(sessionAgent('cursor')).toBe('claude');
  });

  it('approves everything only in the modes that never ask', () => {
    expect(agentArgs('opencode', 'full-auto')).toEqual(['--auto']);
    expect(agentArgs('kilo', 'bypassPermissions')).toEqual(['--auto']);
    expect(agentArgs('opencode', 'on-request')).toEqual([]);
    expect(agentArgs('kilo', 'acceptEdits')).toEqual([]);
    // Codex's approval setting never reaches OpenCode or Kilo.
    expect(agentArgs('opencode', modeFor('opencode', 'bypassPermissions', 'never'))).toEqual([]);
    expect(agentArgs('codex', modeFor('codex', 'bypassPermissions', 'never'))).toEqual([
      '--dangerously-bypass-approvals-and-sandbox',
    ]);
    expect(agentArgs('kilo', modeFor('kilo', 'default', 'untrusted', 'full-auto'))).toEqual(['--auto']);
  });

  it('runs members on the default runtime unless they have their own', () => {
    expect(runtimeOf(member(), bot)).toBe('opencode');
    expect(bot?.model).toBe('halden-llm/qwen3-coder-480b');
    expect(runtimeOf(member(), null)).toBe('claude');
    expect(defaultRuntime(project(), 'opencode')).toBe('opencode');
    // The project's own setting wins over the user's; an agent that cannot be a runtime is no default.
    expect(defaultRuntime(project({ [DEFAULT_RUNTIME_KEY]: 'kilo' }), 'opencode')).toBe('kilo');
    expect(defaultRuntime(project(), 'antigravity')).toBeNull();
    expect(runtimeOf(member(), bot, 'kilo')).toBe('kilo');
    expect(runtimeOf(member('codex'), bot, 'opencode')).toBe('codex');
    expect(modelKey('opencode')).toBe('agents.opencode.model');
  });
});
