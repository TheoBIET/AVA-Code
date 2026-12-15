import { describe, expect, it } from 'vitest';

import type { Project, Repo, Service } from './api';
import { hostedRepos, isMultiRepo, repoKey } from './repos';
import { sampleProjects } from './sampleData';

const repo = (provider: Repo['provider'], host: string, path: string): Repo => ({
  provider,
  url: `https://${host}/${path}`,
  host,
  path,
});

const service = (id: string, r: Repo | null): Service => ({
  id,
  name: id,
  repo: r,
  createdAt: 0,
  parentId: null,
  path: null,
  manifest: null,
  workspace: null,
  inspectedAt: null,
  icon: null,
});

describe('repositories off github.com', () => {
  it('names them by host and path', () => {
    expect(repoKey(repo('github', 'github.com', 'halden/store'))).toBe('halden/store');
    expect(repoKey(repo('gitlab', 'gitlab.com', 'halden/store/email-worker'))).toBe(
      'gitlab.com/halden/store/email-worker',
    );
    expect(repoKey(repo('githubEnterprise', 'github.halden.dev', 'ops/infra'))).toBe('github.halden.dev/ops/infra');
  });

  it('counts GitLab and GitHub Enterprise repositories in a multi-repository project', () => {
    const [base] = sampleProjects();
    if (!base) throw new Error('no sample project');
    const project: Project = {
      ...base,
      parentFolder: true,
      org: null,
      services: [
        service('a', repo('github', 'github.com', 'halden/store')),
        service('b', repo('gitlab', 'gitlab.com', 'halden/store/email-worker')),
        // The same project twice: listed once.
        service('c', repo('gitlab', 'gitlab.com', 'Halden/Store/Email-Worker')),
        service('d', repo('githubEnterprise', 'github.halden.dev', 'ops/infra')),
        service('e', null),
      ],
    };
    expect(hostedRepos(project).map((s) => s.id)).toEqual(['a', 'b', 'd']);
    expect(isMultiRepo(project)).toBe(true);
  });
});
