import { useEffect, useState } from 'react';

import { api, errorMessage, type GitHubAccount, type GitHubCliStatus } from './api';

/**
 * The linked GitHub account (`null` when none, `undefined` while loading), the GitHub CLI's state (checked while no
 * account is linked) and the ways to change them.
 */
export function useGitHub() {
  const [account, setAccount] = useState<GitHubAccount | null | undefined>(undefined);
  const [cli, setCli] = useState<GitHubCliStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api.gitHubAccount().then(
      (a) => current && setAccount(a),
      () => current && setAccount(null),
    );
    return () => {
      current = false;
    };
  }, []);

  // The CLI only matters while no account is linked: check it then, once.
  useEffect(() => {
    if (account !== null || cli !== null) return;
    let current = true;
    api.gitHubCliStatus().then(
      (status) => current && setCli(status),
      () => current && setCli('notInstalled'),
    );
    return () => {
      current = false;
    };
  }, [account, cli]);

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
    account,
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
