import type { AgentKind } from './api';
import { useSettingValue } from './appearance';

/**
 * How an agent opens: as a chat or in a terminal (CLI), as in Orca. `agents.interface` is the user's choice for every
 * agent (absent is the terminal); `agents.<kind>.interface` replaces it for one agent (absent follows the global one).
 * Every agent has a chat: Claude Code over stream-json, Codex over its app-server, the others over ACP (chat.rs).
 */
export type AgentInterface = 'cli' | 'chat';

export const INTERFACE_KEY = 'agents.interface';
export const CHAT_AGENTS: AgentKind[] = ['claude', 'codex', 'opencode', 'kilo', 'cursor', 'antigravity'];
/**
 * The agents whose conversation moves between a chat and a terminal (the same conversation resumed in the other), and
 * whose subagents AVA reads from their transcripts: Claude Code and Codex.
 */
export const SWITCH_AGENTS: AgentKind[] = ['claude', 'codex'];
export const interfaceKey = (kind: AgentKind) => `agents.${kind}.interface`;

const valid = (value: unknown): value is AgentInterface => value === 'chat' || value === 'cli';

/** The interface an agent opens with: its own setting when it has one, else the global one. */
export function agentInterface(kind: AgentKind, global: unknown, own: unknown): AgentInterface {
  if (!CHAT_AGENTS.includes(kind)) return 'cli';
  if (valid(own)) return own;
  return global === 'chat' ? 'chat' : 'cli';
}

/** Each agent's own choice, as settings.json has it now. */
export function useOwnInterfaces(): Partial<Record<AgentKind, unknown>> {
  return {
    claude: useSettingValue(interfaceKey('claude')),
    codex: useSettingValue(interfaceKey('codex')),
    opencode: useSettingValue(interfaceKey('opencode')),
    kilo: useSettingValue(interfaceKey('kilo')),
    cursor: useSettingValue(interfaceKey('cursor')),
    antigravity: useSettingValue(interfaceKey('antigravity')),
  };
}

/** `agentInterface` for the settings as they are now. */
export function useAgentInterface(): (kind: AgentKind) => AgentInterface {
  const global = useSettingValue(INTERFACE_KEY);
  const own = useOwnInterfaces();
  return (kind) => agentInterface(kind, global, own[kind] ?? null);
}
