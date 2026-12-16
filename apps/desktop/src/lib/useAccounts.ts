import { useEffect, useMemo, useState } from 'react';

import { type ForgeAccount, PRIMARY_ACCOUNT_KEY, forgeAccounts, primaryAccount, primaryFirst } from './accounts';
import { setSetting, useUserSettingValue } from './appearance';
import { keep, peek } from './cache';
import { useGitHubAccount } from './useGitHub';
import { useGitLabAccounts } from './useGitLab';

const CACHE_KEY = 'accounts.primary';

/**
 * The user's connected accounts on GitHub and GitLab, the primary first, and the primary one: the one settings.json's
 * `accounts.primary` names, else the only or first one. While the accounts load, the primary is the one seen last
 * (`undefined` before any), so the sidebar's foot does not flicker.
 */
export function useAccounts(): {
  accounts: ForgeAccount[];
  /** `null` without any account; `undefined` while loading, the first time. */
  primary: ForgeAccount | null | undefined;
  loading: boolean;
  /** Several accounts: the user picks the primary one in Settings. */
  choosable: boolean;
  setPrimary: (key: string) => void;
} {
  const github = useGitHubAccount();
  const gitlab = useGitLabAccounts();
  const chosen = useUserSettingValue(PRIMARY_ACCOUNT_KEY);
  const [cached] = useState(() => peek<ForgeAccount>(CACHE_KEY));
  const loading = github === undefined || gitlab === undefined;
  const all = useMemo(() => forgeAccounts(github, gitlab), [github, gitlab]);
  const named = typeof chosen === 'string' ? all.find((a) => a.key === chosen.toLowerCase()) : undefined;
  let primary: ForgeAccount | null | undefined;
  if (named) primary = named;
  else if (loading) primary = cached ?? undefined;
  else primary = primaryAccount(all, chosen);
  const seen = loading ? undefined : primary;
  useEffect(() => {
    if (seen !== undefined) keep(CACHE_KEY, seen);
  }, [seen]);
  return {
    accounts: primaryFirst(all, primary ?? null),
    primary,
    loading,
    choosable: all.length > 1,
    setPrimary: (key) => void setSetting(PRIMARY_ACCOUNT_KEY, key),
  };
}
