// Design servers the backend asks to run (`design-server-run`: the user's Start, or an agent's `design_server_start`):
// the terminals are the UI's, so the project's view opens one, as `lib/memberRuns.ts` does for members.
import type { ServerRun } from './types';

const queue = new Map<string, ServerRun[]>();
const listeners = new Set<() => void>();

export function queueServerRun(run: ServerRun) {
  queue.set(run.projectId, [...(queue.get(run.projectId) ?? []), run]);
  for (const listener of listeners) listener();
}

/** The runs waiting for a project, taken: its view opens their terminals. */
export function takeServerRuns(projectId: string): ServerRun[] {
  const list = queue.get(projectId) ?? [];
  queue.delete(projectId);
  return list;
}

export function onServerRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
