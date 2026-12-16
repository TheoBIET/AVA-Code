import { describe, expect, it } from 'vitest';

import type { Project, Repo, Service } from './api';
import { clonedServices, hostedRepos, isMultiRepo, missingClones, repoKey, repoServices, splitHints } from './repos';
import { sampleFolderOfRepos, sampleProjects } from './sampleData';

/** A project made by opening Halden's folder of repositories. */
function folderProject(): Project {
  const { path, services } = sampleFolderOfRepos();
  const [base] = sampleProjects();
  if (!base) throw new Error('no sample project');
  return { ...base, id: 'halden', name: 'halden', parentFolder: true, path, services };
}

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

describe('a folder of many repositories', () => {
  it('counts every clone as a repository, hosted or not', () => {
    const project = folderProject();
    expect(repoServices(project)).toHaveLength(project.services.length);
    const handbook = project.services.find((s) => s.name === 'handbook');
    expect(handbook?.repo).toBeNull();
    expect(clonedServices(project).map((s) => s.name)).toContain('handbook');
  });

  it('offers to clone back the missing ones that have a remote', () => {
    const project = folderProject();
    expect(missingClones(project).map((s) => s.place)).toEqual(['platform/infra/k8s/charts']);
    const noRemote = {
      ...project,
      services: project.services.map((s) => (s.name === 'handbook' ? { ...s, folder: null } : s)),
    };
    expect(missingClones(noRemote).map((s) => s.name)).not.toContain('handbook');
  });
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

describe('splitHints', () => {
  it('takes the hints out of a clone’s error and keeps the rest whole', () => {
    const error = [
      'Could not clone team/api from gitlab.acme.lan into /home/jules/acme/api.',
      '',
      '1. GitLab CLI over SSH',
      '   git@gitlab.acme.lan: Permission denied (publickey).',
      '',
      'Hint: gitlab.acme.lan refused this machine’s SSH key: AVA retried over HTTPS, below.',
    ].join('\n');
    const { hints, log } = splitHints(error);
    expect(hints).toEqual(['gitlab.acme.lan refused this machine’s SSH key: AVA retried over HTTPS, below.']);
    expect(log.split('\n')).toHaveLength(4);
    expect(log).toContain('Permission denied (publickey).');
    expect(splitHints('fatal: nope')).toEqual({ hints: [], log: 'fatal: nope' });
  });
});
