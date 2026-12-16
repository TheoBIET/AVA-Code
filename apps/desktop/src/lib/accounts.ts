import type { GitHubAccount, GitLabAccount } from './api';
import { type Forge, orgNoun } from './forge';

/**
 * A connected account on a forge, GitHub (through `gh`) or a GitLab host (through `glab`), in one shape: the sidebar's
 * foot, `you` on the boards, Home and the Profile page show the primary one.
 */
export type ForgeAccount = {
  /** `github`, or `gitlab:<host>`: what settings.json's `accounts.primary` holds. */
  key: string;
  forge: Forge;
  /** `github.com`, `gitlab.com` or a self-hosted GitLab's host. */
  host: string;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  /** The account's own page. */
  webUrl: string;
};

/** settings.json: the account shown as the user, `github` or `gitlab:<host>`. */
export const PRIMARY_ACCOUNT_KEY = 'accounts.primary';

export const accountKey = (forge: Forge, host: string): string =>
  forge === 'github' ? 'github' : `gitlab:${host.toLowerCase()}`;

/** The connected accounts, GitHub's first, then gitlab.com, then self-hosted GitLabs by host. */
export function forgeAccounts(
  github: GitHubAccount | null | undefined,
  gitlab: readonly GitLabAccount[] | undefined,
): ForgeAccount[] {
  const out: ForgeAccount[] = [];
  if (github) {
    out.push({
      key: 'github',
      forge: 'github',
      host: 'github.com',
      login: github.login,
      name: github.name,
      avatarUrl: github.avatarUrl || null,
      webUrl: `https://github.com/${github.login}`,
    });
  }
  const labs = [...(gitlab ?? [])].sort(
    (a, b) => Number(b.host === 'gitlab.com') - Number(a.host === 'gitlab.com') || a.host.localeCompare(b.host),
  );
  for (const a of labs) {
    out.push({
      key: accountKey('gitlab', a.host),
      forge: 'gitlab',
      host: a.host,
      login: a.login,
      name: a.name,
      avatarUrl: a.avatarUrl || null,
      webUrl: a.webUrl || `https://${a.host}/${a.login}`,
    });
  }
  return out;
}

/**
 * The account shown as the user: the one settings.json names when it is connected, else the first connected one
 * (GitHub, then gitlab.com, then the others). Null without any.
 */
export function primaryAccount(accounts: readonly ForgeAccount[], chosen: unknown): ForgeAccount | null {
  const named = typeof chosen === 'string' ? accounts.find((a) => a.key === chosen.toLowerCase()) : undefined;
  return named ?? accounts[0] ?? null;
}

/** The accounts, the primary first. */
export function primaryFirst(accounts: readonly ForgeAccount[], primary: ForgeAccount | null): ForgeAccount[] {
  if (!primary) return [...accounts];
  return [primary, ...accounts.filter((a) => a.key !== primary.key)];
}

/** Where an account lives, for a line under its name: "GitHub", "GitLab", "GitLab · gitlab.acme.dev". */
export function accountSite(account: Pick<ForgeAccount, 'forge' | 'host'>): string {
  if (account.forge === 'github') return 'GitHub';
  return account.host === 'gitlab.com' ? 'GitLab' : `GitLab · ${account.host}`;
}

/** The forges the user has an account on. */
export function connectedForges(accounts: readonly ForgeAccount[]): Set<Forge> {
  return new Set(accounts.map((a) => a.forge));
}

/** The forge the user's accounts are all on, or null with none or both: the words that fit (`forge.ts`). */
export function soleForge(accounts: readonly ForgeAccount[]): Forge | null {
  const forges = connectedForges(accounts);
  return forges.size === 1 ? ([...forges][0] ?? null) : null;
}

/** "Follow an organization", "Follow a group", or "Follow an organization or group", as the accounts say. */
export function followLabel(accounts: readonly ForgeAccount[]): string {
  const noun = orgNoun(soleForge(accounts));
  return noun === 'group' ? 'Follow a group' : `Follow an ${noun}`;
}
