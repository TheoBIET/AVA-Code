import { useCallback, useEffect, useState } from 'react';

import { type AgentKind, type AgentsOverview, api, errorMessage, type UsageReport } from './api';

/**
 * The installed agents and their accounts, reloaded when the window regains focus: signing in happens in Terminal.
 */
export function useAgents() {
  const [overview, setOverview] = useState<AgentsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setOverview(await api.agentsOverview());
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void reload();
    window.addEventListener('focus', reload);
    // Quotas move while agents run in other windows.
    const id = setInterval(() => void reload(), 60_000);
    return () => {
      window.removeEventListener('focus', reload);
      clearInterval(id);
    };
  }, [reload]);

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    try {
      setError(null);
      await action();
      await reload();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  }

  return {
    overview,
    error,
    reload,
    dismissError: () => setError(null),
    addAccount: (kind: AgentKind, label: string) => run(() => api.addAgentAccount(kind, label)),
    signIn: (accountId: string) => run(() => api.agentSignIn(accountId)),
    open: (accountId: string) => run(() => api.openAgent(accountId, null)),
    setActive: (kind: AgentKind, accountId: string) => run(() => api.setActiveAgent(kind, accountId)),
    remove: (accountId: string) => run(() => api.removeAgentAccount(accountId)),
    trackClaudeQuota: (on: boolean) => run(() => (on ? api.enableClaudeQuota() : api.disableClaudeQuota())),
  };
}

export type Agents = ReturnType<typeof useAgents>;

/** The usage report for the last `days` days; reading the logs the first time takes a few seconds. */
export function useUsage(days: number) {
  const [report, setReport] = useState<{ days: number; data: UsageReport } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api.usageReport(days).then(
      (data) => {
        if (!current) return;
        setError(null);
        setReport({ days, data });
      },
      (e: unknown) => current && setError(errorMessage(e)),
    );
    return () => {
      current = false;
    };
  }, [days]);

  // The previous range stays on screen while the next one loads.
  return { report: report?.data ?? null, loading: report?.days !== days, error };
}
