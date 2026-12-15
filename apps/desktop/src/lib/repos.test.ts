import { describe, expect, it } from 'vitest';

import type { Project } from './api';
import { clonedServices, missingClones, repoServices } from './repos';
import { sampleFolderOfRepos, sampleProjects } from './sampleData';

/** A project made by opening Halden's folder of repositories. */
function folderProject(): Project {
  const { path, services } = sampleFolderOfRepos();
  const [base] = sampleProjects();
  if (!base) throw new Error('no sample project');
  return { ...base, id: 'halden', name: 'halden', parentFolder: true, path, services };
}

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
