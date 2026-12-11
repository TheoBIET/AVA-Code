import { useSyncExternalStore } from 'react';

/**
 * The shown project's branch and its sync with the upstream, for the status bar; null outside a repository. `repo`
 * names the repository in a project of several.
 */
export type BranchStatus = {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  repo?: string | null;
};

let current: BranchStatus | null = null;
const listeners = new Set<() => void>();

export function setBranchStatus(status: BranchStatus | null) {
  const same =
    current === status ||
    (current &&
      status &&
      current.branch === status.branch &&
      current.repo === status.repo &&
      current.upstream === status.upstream &&
      current.ahead === status.ahead &&
      current.behind === status.behind);
  if (same) return;
  current = status;
  for (const listener of listeners) listener();
}

/** The branch now, outside React. */
export function currentBranch(): string | null {
  return current?.branch ?? null;
}

export function useBranchStatus(): BranchStatus | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
