import { useSyncExternalStore } from 'react';

/**
 * Asks from a project's menu, anywhere, that its view do something it alone can show: open the icon picker on its
 * logo, rename it, pick repositories to add, an organization to follow, or a parent folder. The project's view takes the request once
 * it is on screen.
 */
export type ProjectRequest = 'logo' | 'rename' | 'addRepos' | 'followOrg' | 'parentFolder';

let pending: { projectId: string; kind: ProjectRequest } | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

export function requestProject(projectId: string, kind: ProjectRequest) {
  pending = { projectId, kind };
  changed();
}

/** Whether this was asked of the project; `take` clears the request. */
export function useProjectRequest(projectId: string, kind: ProjectRequest): [boolean, () => void] {
  const asked = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pending?.projectId === projectId && pending.kind === kind,
  );
  return [
    asked,
    () => {
      if (pending?.projectId !== projectId || pending.kind !== kind) return;
      pending = null;
      changed();
    },
  ];
}
