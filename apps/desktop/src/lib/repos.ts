import type { Project, Service } from './api';

/** The services that are a repository of their own (a monorepo's packages share their parent's). */
export const repoServices = (project: Project): Service[] =>
  project.services.filter((s) => s.parentId === null && s.repo !== null);

/**
 * The repositories on this Mac, as the backend's `repos::roots` lists them: the services' clones, each folder once.
 * The project's own folder is one when a service names it.
 */
export function clonedServices(project: Project): Service[] {
  const seen = new Set<string>();
  return repoServices(project).filter((s) => {
    if (!s.folder || seen.has(s.folder)) return false;
    seen.add(s.folder);
    return true;
  });
}

/** Several repositories on this Mac: the one-repo views (Source control, Releases) get a switcher. */
export const hasSeveralRepos = (project: Project): boolean => clonedServices(project).length > 1;

/** The service whose repository the one-repo views follow: the one picked, else the project folder's, else the first. */
export function focusedService(project: Project): Service | null {
  const cloned = clonedServices(project);
  return (
    cloned.find((s) => s.id === project.repoFocus) ?? cloned.find((s) => s.folder === project.path) ?? cloned[0] ?? null
  );
}

/** Repository services not cloned yet, in a project whose folder is the parent of its clones. */
export const missingClones = (project: Project): Service[] =>
  project.parentFolder && project.path ? repoServices(project).filter((s) => !s.folder) : [];

/** The last folder name of a path. */
export const folderName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() ?? path;
