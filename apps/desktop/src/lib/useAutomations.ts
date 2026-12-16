import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useState } from 'react';

import { type Automation, api, type Run } from './api';
import { native } from './native';

/**
 * The automations and runs of a project (or every one, `null`, on Home), followed live through the backend's
 * `automations-changed` and `runs-changed` events, or every two seconds in the browser demo.
 */
export function useAutomations(projectId: string | null) {
  const [automations, setAutomations] = useState<Automation[] | null>(null);
  const [runs, setRuns] = useState<Run[] | null>(null);
  const reload = useCallback(() => {
    api.listAutomations(projectId).then(setAutomations, () => setAutomations([]));
    api.listRuns(projectId).then(setRuns, () => setRuns([]));
  }, [projectId]);
  useEffect(() => {
    reload();
    if (!native) {
      const id = window.setInterval(reload, 2000);
      return () => window.clearInterval(id);
    }
    const offs = ['automations-changed', 'runs-changed'].map((event) => listen(event, reload));
    return () => {
      for (const off of offs) void off.then((unlisten) => unlisten());
    };
  }, [reload]);
  return { automations, runs, reload };
}
