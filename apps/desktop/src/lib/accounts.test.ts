import { describe, expect, it } from 'vitest';

import { accountSite, forgeAccounts, primaryAccount, primaryFirst } from './accounts';
import type { GitHubAccount, GitLabAccount } from './api';

const github: GitHubAccount = { login: 'jules-moreau', name: 'Jules Moreau', avatarUrl: 'gh.png' };
const lab = (host: string, login = 'jules'): GitLabAccount => ({
  host,
  login,
  name: null,
  avatarUrl: '',
  webUrl: `https://${host}/${login}`,
});

describe('connected accounts', () => {
  it('lists GitHub first, then gitlab.com, then self-hosted GitLabs by host', () => {
    const all = forgeAccounts(github, [lab('gitlab.halden.dev'), lab('gitlab.com'), lab('code.acme.io')]);
    expect(all.map((a) => a.key)).toEqual([
      'github',
      'gitlab:gitlab.com',
      'gitlab:code.acme.io',
      'gitlab:gitlab.halden.dev',
    ]);
    expect(all[0]).toMatchObject({ forge: 'github', host: 'github.com', webUrl: 'https://github.com/jules-moreau' });
    expect(all[1]?.avatarUrl).toBeNull();
  });

  it('is empty while nothing is connected or still loading', () => {
    expect(forgeAccounts(null, [])).toEqual([]);
    expect(forgeAccounts(undefined, undefined)).toEqual([]);
  });
});

describe('the primary account', () => {
  const all = forgeAccounts(github, [lab('gitlab.com'), lab('gitlab.halden.dev', 'jmoreau')]);

  it('is the one settings.json names', () => {
    expect(primaryAccount(all, 'gitlab:gitlab.halden.dev')?.login).toBe('jmoreau');
    expect(primaryAccount(all, 'GitLab:GitLab.com')?.key).toBe('gitlab:gitlab.com');
    // A host glab knows in capitals is still the one named.
    const upper = forgeAccounts(null, [lab('gitlab.com'), lab('GitLab.Acme.dev', 'jo')]);
    expect(primaryAccount(upper, 'gitlab:gitlab.acme.dev')?.login).toBe('jo');
  });

  it('falls back to the first one when the named account is gone or nothing is named', () => {
    expect(primaryAccount(all, 'gitlab:gone.example')?.key).toBe('github');
    expect(primaryAccount(all, undefined)?.key).toBe('github');
    expect(primaryAccount(all, 42)?.key).toBe('github');
  });

  it('is the only account when there is one, whatever is named', () => {
    const only = forgeAccounts(null, [lab('gitlab.com')]);
    expect(primaryAccount(only, 'github')?.key).toBe('gitlab:gitlab.com');
  });

  it('is null without any account', () => {
    expect(primaryAccount([], 'github')).toBeNull();
  });

  it('comes first in the list', () => {
    const primary = primaryAccount(all, 'gitlab:gitlab.halden.dev');
    expect(primaryFirst(all, primary).map((a) => a.key)).toEqual([
      'gitlab:gitlab.halden.dev',
      'github',
      'gitlab:gitlab.com',
    ]);
    expect(primaryFirst(all, null)).toEqual(all);
  });

  it('names its site, with the host of a self-hosted GitLab', () => {
    expect(accountSite({ forge: 'github', host: 'github.com' })).toBe('GitHub');
    expect(accountSite({ forge: 'gitlab', host: 'gitlab.com' })).toBe('GitLab');
    expect(accountSite({ forge: 'gitlab', host: 'gitlab.halden.dev' })).toBe('GitLab · gitlab.halden.dev');
  });
});
