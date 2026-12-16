import type { AgentKind, Bot, Member, Project } from './api';

/*
 * What a team member runs on, as the backend decides it (bots.rs): its own runtime, else the project's or the user's
 * default, else its bot's first; and the model each runtime is given.
 */

/** settings.json (a project's override first): the runtime members without one of their own run on (bots.rs). */
export const DEFAULT_RUNTIME_KEY = 'agents.defaultRuntime';
/** settings.json: the model a runtime is given when its member has none for it (`agents.opencode.model`). */
export const modelKey = (kind: AgentKind) => `agents.${kind}.model`;
/** The runtimes a member may run on: those AVA can start headless and give an identity to. */
export const MEMBER_RUNTIMES: AgentKind[] = ['claude', 'codex', 'opencode', 'kilo'];

const isRuntime = (value: unknown): value is AgentKind => MEMBER_RUNTIMES.some((k) => k === value);

/** The default runtime of a project: its own setting, else the user's (`user`); null for each bot's first. */
export function defaultRuntime(project: Pick<Project, 'settings'> | null, user: unknown): AgentKind | null {
  const own = project?.settings?.[DEFAULT_RUNTIME_KEY];
  if (isRuntime(own)) return own;
  return isRuntime(user) ? user : null;
}

/** The agent a member runs on: its own, else the default runtime (`fallback`), else its bot's first. */
export function runtimeOf(member: Member, bot: Bot | null, fallback: AgentKind | null = null): AgentKind {
  return member.runtime ?? fallback ?? bot?.runtimes[0] ?? 'claude';
}
