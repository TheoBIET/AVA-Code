import type { AgentKind } from './api';

/**
 * Members started or stopped by an agent (the board's `start_member` and `stop_member`, or a task the orchestrator or
 * the lead gives): the backend asks, the project's view opens or closes the terminals, which are the UI's.
 */
export type MemberRun = {
  projectId: string;
  memberId: string;
  taskId: string | null;
  action: 'start' | 'stop' | 'restart';
  /** Who asked: "Orchestrator", "Lead", an agent. */
  by: string;
  /** Started by an assignment: not when the member already has an agent open. */
  unlessRunning: boolean;
  /** A delegation's child to run in a terminal in its worktree, or to stop (delegations.rs). */
  delegation?: {
    id: string;
    workspace: string;
    /** Any runtime a delegation can run on (Claude Code, Codex, OpenCode, Kilo). */
    agent: AgentKind;
    model: string | null;
    access: 'readOnly' | 'edit' | 'full';
    prompt: string;
    title: string;
  };
};

export const MEMBER_RUN_EVENT = 'member-run';

/** The id the project's orchestrator session runs as, in place of a team member's. */
export const ORCHESTRATOR = 'orchestrator';

const queue = new Map<string, MemberRun[]>();
const listeners = new Set<() => void>();

export function queueRun(run: MemberRun) {
  queue.set(run.projectId, [...(queue.get(run.projectId) ?? []), run]);
  for (const listener of listeners) listener();
}

/** The runs waiting for a project, taken: its view does them. */
export function takeRuns(projectId: string): MemberRun[] {
  const list = queue.get(projectId) ?? [];
  queue.delete(projectId);
  return list;
}

export function onRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
