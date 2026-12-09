import type { AgentKind } from './api';
import { useSettingValue } from './appearance';

/**
 * How an agent opens: as a chat or in a terminal (CLI), as in Orca. `agents.interface` is the user's choice for every
 * agent (absent is the terminal); `agents.claude.interface` and `agents.codex.interface` replace it for one agent
 * (absent follows the global one). Only these two have a chat; the others are always a terminal.
 */
export type AgentInterface = 'cli' | 'chat';

export const INTERFACE_KEY = 'agents.interface';
export const CHAT_AGENTS: AgentKind[] = ['claude', 'codex'];
export const interfaceKey = (kind: AgentKind) => `agents.${kind}.interface`;

const valid = (value: unknown): value is AgentInterface => value === 'chat' || value === 'cli';

/** The interface an agent opens with: its own setting when it has one, else the global one. */
export function agentInterface(kind: AgentKind, global: unknown, own: unknown): AgentInterface {
  if (!CHAT_AGENTS.includes(kind)) return 'cli';
  if (valid(own)) return own;
  return global === 'chat' ? 'chat' : 'cli';
}

/** `agentInterface` for the settings as they are now. */
export function useAgentInterface(): (kind: AgentKind) => AgentInterface {
  const global = useSettingValue(INTERFACE_KEY);
  const claude = useSettingValue(interfaceKey('claude'));
  const codex = useSettingValue(interfaceKey('codex'));
  return (kind) => {
    let own: unknown = null;
    if (kind === 'claude') own = claude;
    if (kind === 'codex') own = codex;
    return agentInterface(kind, global, own);
  };
}
