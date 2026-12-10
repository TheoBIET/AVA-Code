import { useSyncExternalStore } from 'react';

/**
 * "Change icon" from a project's menu: the overview, opened on that project, takes the request and opens the icon
 * picker on its logo, where the change can be seen.
 */
let pending: string | null = null;
const listeners = new Set<() => void>();

export function requestLogoPicker(projectId: string) {
  pending = projectId;
  for (const listener of listeners) listener();
}

/** Whether the project's logo picker was asked for; `done` takes the request. */
export function useLogoRequest(projectId: string): [boolean, () => void] {
  const asked = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pending === projectId,
  );
  return [
    asked,
    () => {
      if (pending !== projectId) return;
      pending = null;
      for (const listener of listeners) listener();
    },
  ];
}
