import type { AgentKind } from './api';

/**
 * The agent a session opens with, as in Orca: settings.json's `sessions.agent` (`claude`, `codex`, `opencode`, `kilo`
 * or `none`), started in a terminal tab with its permission settings when one arrives on a session.
 */
export const AGENT_KEY = 'sessions.agent';
export const CLAUDE_PERMISSIONS_KEY = 'sessions.claude.permissionMode';
export const CODEX_APPROVAL_KEY = 'sessions.codex.approval';

export type SessionAgent = 'claude' | 'codex' | 'opencode' | 'kilo' | 'none';

export const CLAUDE_MODES = [
  { id: 'default', label: 'Ask each time', detail: 'Claude Code asks before it edits a file or runs a command.' },
  { id: 'acceptEdits', label: 'Accept edits', detail: 'File edits go through without asking. Commands still ask.' },
  { id: 'plan', label: 'Plan first', detail: 'Claude Code writes a plan and waits for your go-ahead.' },
  {
    id: 'bypassPermissions',
    label: 'Never ask',
    detail: 'Everything runs without asking. Only for sessions you trust.',
  },
] as const;

export const CODEX_MODES = [
  {
    id: 'untrusted',
    label: 'Ask each time',
    detail: "Codex asks before running anything that isn't known to be safe.",
  },
  {
    id: 'on-request',
    label: 'Ask when needed',
    detail: "Codex works in the session's folder and asks to go outside it.",
  },
  {
    id: 'full-auto',
    label: 'Work on its own',
    detail: "Codex edits and runs commands in the session's folder without asking.",
  },
  { id: 'never', label: 'Never ask', detail: 'No approvals and no sandbox. Only for sessions you trust.' },
] as const;

export function sessionAgent(value: unknown): SessionAgent {
  return value === 'codex' || value === 'opencode' || value === 'kilo' || value === 'none' ? value : 'claude';
}

/**
 * The permission setting an agent goes by: Claude Code's, Codex's, or `own` for OpenCode and Kilo, which ask as their own
 * config says (Codex's approval setting is not theirs).
 */
export function modeFor(kind: AgentKind, claude: unknown, codex: unknown, own: unknown = null): unknown {
  if (kind === 'claude') return claude;
  if (kind === 'codex') return codex;
  return own;
}

/** The agent's arguments for its permission setting. */
export function agentArgs(kind: AgentKind, mode: unknown): string[] {
  if (kind === 'claude') {
    const id = CLAUDE_MODES.find((m) => m.id === mode)?.id ?? 'default';
    return id === 'default' ? [] : ['--permission-mode', id];
  }
  if (kind === 'codex') {
    if (mode === 'full-auto') return ['--full-auto'];
    if (mode === 'never') return ['--dangerously-bypass-approvals-and-sandbox'];
    if (mode === 'untrusted') return ['--ask-for-approval', 'untrusted'];
    return ['--ask-for-approval', 'on-request'];
  }
  // OpenCode and Kilo ask by their own config; the modes that never ask approve everything (`--auto`).
  if (kind === 'opencode' || kind === 'kilo')
    return mode === 'bypassPermissions' || mode === 'full-auto' || mode === 'never' ? ['--auto'] : [];
  return [];
}
