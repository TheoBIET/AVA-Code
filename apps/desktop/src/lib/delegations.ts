import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useState } from 'react';

import { api, type Delegation, DELEGATIONS_CHANGED, type Delegations } from './api';
import { keep, peek } from './cache';
import { native } from './native';

export * from './delegationItems';

/**
 * Delegations in the UI (delegations.rs): work an agent handed to a child agent with a brief. The backend owns them;
 * this follows its event. Their pure logic is in `delegationItems.ts`.
 */

/** The project's delegations and their numbers, kept up to date. */
export function useDelegations(projectId: string): Delegations | null {
  const key = `delegations:${projectId}`;
  const [data, setData] = useState<Delegations | null>(() => peek(key));
  const load = useCallback(() => {
    api.listDelegations(projectId).then(
      (answer) => setData(keep(key, answer)),
      () => setData(null),
    );
  }, [key, projectId]);
  useEffect(() => {
    load();
    const stop = native
      ? listen<Delegation>(DELEGATIONS_CHANGED, (e) => {
          if (e.payload.projectId === projectId) load();
        })
      : null;
    // The browser preview's backend says it on the window.
    window.addEventListener(DELEGATIONS_CHANGED, load);
    return () => {
      void stop?.then((f) => f());
      window.removeEventListener(DELEGATIONS_CHANGED, load);
    };
  }, [load, projectId]);
  return data;
}
