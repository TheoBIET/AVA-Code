import { describe, expect, it } from 'vitest';

import type { RepoProvider } from './api';
import { changeNoun, changeRef, changeShort, forgeName, forgeOfUrl, forgesOf, orgNoun, projectForge } from './forge';

type Hosted = { repo: { provider: RepoProvider } | null };
const service = (provider: RepoProvider | null): Hosted => ({ repo: provider ? { provider } : null });
const project = (services: Hosted[], org: { provider: 'github' | 'gitlab' } | null = null) => ({ services, org });

describe('the forge of a project', () => {
  it('is the one its repositories live on', () => {
    expect(projectForge(project([service('gitlab'), service(null)]))).toBe('gitlab');
    expect(projectForge(project([service('githubEnterprise')]))).toBe('github');
  });

  it('is unknown with none, or with both', () => {
    expect(projectForge(project([]))).toBeNull();
    expect(projectForge(project([service('github'), service('gitlab')]))).toBeNull();
    expect(forgesOf(project([service('gitlab'), service('github')]))).toEqual(['github', 'gitlab']);
  });

  it('counts the organization or group it follows', () => {
    const org = { provider: 'gitlab' as const };
    expect(projectForge(project([], org))).toBe('gitlab');
  });
});

describe('the words for a forge', () => {
  it('says its own words where it is known', () => {
    expect(forgeName('gitlab')).toBe('GitLab');
    expect(changeNoun('github')).toBe('pull request');
    expect(changeNoun('gitlab', { plural: true, capital: true })).toBe('Merge requests');
    expect(changeShort('gitlab')).toBe('MR');
    expect(changeRef('github', 12)).toBe('PR #12');
    expect(changeRef('gitlab', 12)).toBe('MR !12');
    expect(orgNoun('gitlab')).toBe('group');
  });

  it('fits both where it is not', () => {
    expect(forgeName(null)).toBe('GitHub or GitLab');
    expect(changeNoun(null, { capital: true })).toBe('Pull or merge request');
    expect(changeNoun(undefined, { plural: true })).toBe('pull or merge requests');
    expect(changeShort(null)).toBe('PR/MR');
    expect(changeRef(null, 3)).toBe('#3');
    expect(orgNoun(null)).toBe('organization or group');
  });

  it('reads the forge from a link', () => {
    expect(forgeOfUrl('https://github.com/halden/store-web/pull/231')).toBe('github');
    expect(forgeOfUrl('https://gitlab.halden.dev/halden/warehouse/stock-sync/-/merge_requests/4')).toBe('gitlab');
    expect(forgeOfUrl('https://gitlab.com/halden/platform/infra')).toBe('gitlab');
    expect(forgeOfUrl('https://github.acme.io/shop/api/pull/7')).toBe('github');
    expect(forgeOfUrl('https://example.com/x')).toBeNull();
    expect(forgeOfUrl(null)).toBeNull();
  });
});
