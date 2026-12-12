/**
 * The agents a session's terminals and chats run, as one place to talk to them from elsewhere (a goal's next prompt,
 * a re-brief): each agent terminal or chat registers how to send it a message and how to interrupt it, by the folder
 * it works in. Also when the user last typed to a session's agent, for the "running without you" nudge.
 */
export type AgentInput = {
  /** A message, sent as if typed, then Enter. */
  send: (text: string) => void;
  /** Stops the turn in progress: Escape in a terminal, the chat's Stop. */
  interrupt: () => void;
};

const inputs = new Map<string, AgentInput[]>();
const lastInput = new Map<string, number>();

/** Registers an agent working in `workspace`; returns the way to take it back. The last one registered answers. */
export function registerAgentInput(workspace: string, input: AgentInput): () => void {
  const list = inputs.get(workspace) ?? [];
  inputs.set(workspace, [...list, input]);
  return () => {
    const left = (inputs.get(workspace) ?? []).filter((i) => i !== input);
    if (left.length) inputs.set(workspace, left);
    else inputs.delete(workspace);
  };
}

const current = (workspace: string) => inputs.get(workspace)?.at(-1);

export function hasAgentInput(workspace: string): boolean {
  return current(workspace) !== undefined;
}

/** Sends `text` to the agent working in `workspace`: false when none is open. */
export function sendToAgent(workspace: string, text: string): boolean {
  const input = current(workspace);
  input?.send(text);
  return input !== undefined;
}

/** Interrupts the agent working in `workspace`: false when none is open. */
export function interruptAgent(workspace: string): boolean {
  const input = current(workspace);
  input?.interrupt();
  return input !== undefined;
}

/** The user typed or sent something to the agent in `workspace`. */
export function noteInput(workspace: string, at = Date.now()) {
  lastInput.set(workspace, at);
}

/** When the user last typed to the agent in `workspace`, in milliseconds; undefined when never in this run of AVA. */
export function lastInputAt(workspace: string): number | undefined {
  return lastInput.get(workspace);
}

/** Sent (with the session's path) when a session's goal changed: whatever shows it reads it again. */
export const GOAL_CHANGED = 'ava-goal-changed';

/** How long an agent may run without the user before AVA offers to interrupt it and re-brief. */
export const NUDGE_AFTER = 25 * 60_000;

/**
 * Minutes an agent has been running without the user, once past `NUDGE_AFTER`; null otherwise. Running since
 * `workingSince` (its turn began), counted from the user's last input when that is later.
 */
export function unattendedMinutes(
  working: boolean,
  workingSince: number | undefined,
  input: number | undefined,
  now: number,
): number | null {
  if (!working || workingSince === undefined) return null;
  const since = Math.max(workingSince, input ?? 0);
  const elapsed = now - since;
  return elapsed >= NUDGE_AFTER ? Math.floor(elapsed / 60_000) : null;
}
