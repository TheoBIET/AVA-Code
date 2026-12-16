import { useEffect, useState, useSyncExternalStore } from 'react';

import { api, errorMessage, type GitLabAccount, type GitLabCliState } from './api';

/** The linked accounts, shared by every view that reads them: `undefined` until read once. */
let accounts: GitLabAccount[] | undefined;
let loading = false;
const listeners = new Set<() => void>();

function setAccounts(next: GitLabAccount[]) {
  accounts = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (accounts === undefined && !loading) {
    loading = true;
    api.gitLabAccounts().then(
      (list) => setAccounts(list),
      () => setAccounts([]),
    );
  }
  return () => listeners.delete(listener);
}

/** The linked GitLab accounts, one per host; `undefined` while loading. */
export function useGitLabAccounts(): GitLabAccount[] | undefined {
  return useSyncExternalStore(subscribe, () => accounts);
}

/**
 * The linked GitLab accounts, the GitLab CLI's state (installed, the hosts it knows and whether it is signed in to
 * each, read when asked) and the ways to change them.
 */
export function useGitLab() {
  const list = useGitLabAccounts();
  const [cli, setCli] = useState<GitLabCliState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The CLI is read once, to offer the hosts it is signed in to.
  useEffect(() => {
    let current = true;
    api.gitLabCliStatus().then(
      (state) => current && setCli(state),
      () => current && setCli({ installed: false, hosts: [] }),
    );
    return () => {
      current = false;
    };
  }, []);

  /** True when it went through; the error shows otherwise. */
  async function run(action: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return {
    accounts: list,
    cli,
    busy,
    error,
    checkCli: () => run(async () => setCli(await api.gitLabCliStatus())),
    connect: (host: string) =>
      run(async () => {
        const account = await api.connectGitLab(host);
        setAccounts([...(accounts ?? []).filter((a) => a.host !== account.host), account]);
      }),
    disconnect: (host: string) =>
      run(async () => {
        await api.disconnectGitLab(host);
        setAccounts((accounts ?? []).filter((a) => a.host !== host));
      }),
  };
}

export type GitLab = ReturnType<typeof useGitLab>;
