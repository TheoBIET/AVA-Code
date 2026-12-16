import { useEffect, useState, useSyncExternalStore } from 'react';

import { api, errorMessage, type GitHubAccount, type GitHubCliStatus } from './api';

/** The linked account, shared by every view that reads it: `undefined` until read once, `null` when none. */
let account: GitHubAccount | null | undefined;
let loading = false;
const listeners = new Set<() => void>();

function setAccount(next: GitHubAccount | null) {
  account = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (account === undefined && !loading) {
    loading = true;
    api.gitHubAccount().then(
      (found) => setAccount(found),
      () => setAccount(null),
    );
  }
  return () => listeners.delete(listener);
}

/** The linked GitHub account: `null` when none, `undefined` while loading. */
export function useGitHubAccount(): GitHubAccount | null | undefined {
  return useSyncExternalStore(subscribe, () => account);
}

/**
 * The linked GitHub account (`null` when none, `undefined` while loading), the GitHub CLI's state (checked while no
 * account is linked) and the ways to change them.
 */
export function useGitHub() {
  const current = useGitHubAccount();
  const [cli, setCli] = useState<GitHubCliStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The CLI only matters while no account is linked: check it then, once.
  useEffect(() => {
    if (current !== null || cli !== null) return;
    let alive = true;
    api.gitHubCliStatus().then(
      (status) => alive && setCli(status),
      () => alive && setCli('notInstalled'),
    );
    return () => {
      alive = false;
    };
  }, [current, cli]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return {
    account: current,
    cli,
    busy,
    error,
    checkCli: () => run(async () => setCli(await api.gitHubCliStatus())),
    connect: () => run(async () => setAccount(await api.connectGitHub())),
    disconnect: () =>
      run(async () => {
        await api.disconnectGitHub();
        setAccount(null);
        setCli(await api.gitHubCliStatus());
      }),
  };
}

export type GitHub = ReturnType<typeof useGitHub>;
