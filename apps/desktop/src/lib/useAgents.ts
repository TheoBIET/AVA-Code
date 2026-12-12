import { useCallback, useEffect, useState } from 'react';

import { type AgentKind, type AgentsOverview, api, errorMessage, type UsageReport } from './api';
import { foregroundInterval } from './interval';
import { notify } from './notify';
import { optimistic } from './optimistic';

/**
 * The installed agents and their accounts, reloaded when the window regains focus: signing in happens in Terminal.
 */
export function useAgents() {
  const [overview, setOverview] = useState<AgentsOverview | null>(null);

  const reload = useCallback(async () => {
    try {
      setOverview(await api.agentsOverview());
    } catch (e) {
      // One toast, however many times it fails: it reloads every minute.
      notify.error('Couldn’t read the agents', e, { id: 'agents' });
    }
  }, []);

  useEffect(() => {
    void reload();
    window.addEventListener('focus', reload);
    // Quotas move while agents run in other windows.
    // Focus reads again already: no catch-up call on coming back.
    const stop = foregroundInterval(() => void reload(), 60_000, { onReturn: false });
    return () => {
      window.removeEventListener('focus', reload);
      stop();
    };
  }, [reload]);

  /** Runs an account action, then reads the agents again; a failure says why in a toast, with Retry. */
  const run = (error: string, action: () => Promise<unknown>) =>
    optimistic({ call: action, commit: () => void reload(), error });

  return {
    overview,
    reload,
    addAccount: (kind: AgentKind, label: string) =>
      run('Couldn’t add the account', () => api.addAgentAccount(kind, label)),
    signIn: (accountId: string) => run('Couldn’t start signing in', () => api.agentSignIn(accountId)),
    open: (accountId: string) => run('Couldn’t open the agent', () => api.openAgent(accountId, null)),
    /** Optimistic: the account is marked active at once. */
    setActive: (kind: AgentKind, accountId: string) => {
      const before = overview;
      return optimistic({
        apply: () =>
          setOverview(
            (o) =>
              o && {
                ...o,
                agents: o.agents.map((a) =>
                  a.kind === kind
                    ? { ...a, accounts: a.accounts.map((c) => ({ ...c, active: c.id === accountId })) }
                    : a,
                ),
              },
          ),
        call: () => api.setActiveAgent(kind, accountId),
        commit: () => void reload(),
        rollback: () => setOverview(before),
        error: 'Couldn’t switch the account',
      });
    },
    /** Optimistic: the account leaves the list at once. */
    remove: (accountId: string) => {
      const before = overview;
      return optimistic({
        apply: () =>
          setOverview(
            (o) =>
              o && {
                ...o,
                agents: o.agents.map((a) => ({ ...a, accounts: a.accounts.filter((c) => c.id !== accountId) })),
              },
          ),
        call: () => api.removeAgentAccount(accountId),
        commit: () => void reload(),
        rollback: () => setOverview(before),
        error: 'Couldn’t remove the account',
      });
    },
    trackClaudeQuota: (on: boolean) =>
      run('Couldn’t change quota tracking', () => (on ? api.enableClaudeQuota() : api.disableClaudeQuota())),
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
