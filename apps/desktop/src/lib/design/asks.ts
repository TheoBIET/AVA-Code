// Requests to an agent made from the canvas ("Ask an agent" on an element, "3 variants of…"): the project's view opens
// the session's agent with the prompt, as `lib/memberRuns.ts` does for members.

export type Ask = {
  projectId: string;
  /** The folder the agent works in: the copy the canvas shows. */
  folder: string;
  prompt: string;
  /** The tab's title. */
  title: string;
};

const queue = new Map<string, Ask[]>();
const listeners = new Set<() => void>();

export function queueAsk(ask: Ask) {
  queue.set(ask.projectId, [...(queue.get(ask.projectId) ?? []), ask]);
  for (const listener of listeners) listener();
}

/** The asks waiting for a project, taken: its view starts their agents. */
export function takeAsks(projectId: string): Ask[] {
  const list = queue.get(projectId) ?? [];
  queue.delete(projectId);
  return list;
}

export function onAsks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
