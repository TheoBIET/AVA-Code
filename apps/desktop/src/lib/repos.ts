import type { Project, Repo, Service } from './api';

/**
 * The services that are a repository of their own (a monorepo's packages share their parent's): a hosted one, or a clone
 * on this Mac whose remote AVA does not read, or that has none.
 */
export const repoServices = (project: Project): Service[] =>
  project.services.filter((s) => s.parentId === null && (s.repo !== null || Boolean(s.folder) || Boolean(s.remote)));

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

/** Repository services not cloned yet, in a project whose folder is the parent of its clones (back at their place). */
export const missingClones = (project: Project): Service[] =>
  project.parentFolder && project.path
    ? repoServices(project).filter((s) => !s.folder && (s.repo !== null || Boolean(s.remote)))
    : [];

/** The last folder name of a path. */
export const folderName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() ?? path;

/** The project's GitHub repositories, one service each (the first that names it). */
export function githubRepos(project: Project): Service[] {
  const seen = new Set<string>();
  return repoServices(project).filter((s) => {
    if (s.repo?.provider !== 'github' || seen.has(s.repo.path)) return false;
    seen.add(s.repo.path);
    return true;
  });
}

/**
 * How the overview names a repository to the backend: `owner/name` on github.com, `host/path` elsewhere (a GitLab
 * project, a GitHub Enterprise repository).
 */
export const repoKey = (repo: Repo): string => (repo.provider === 'github' ? repo.path : `${repo.host}/${repo.path}`);

/** The project's repositories on GitHub, GitLab or a GitHub Enterprise, one service each (the first that names it). */
export function hostedRepos(project: Project): Service[] {
  const seen = new Set<string>();
  return repoServices(project).filter((s) => {
    if (!s.repo) return false;
    const key = repoKey(s.repo).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * A project of several repositories (a parent folder, an organization, or several clones): the Overview and Releases
 * show one of them, or all of them. A project of one repository with a few side services is not one.
 */
export const isMultiRepo = (project: Project): boolean =>
  (Boolean(project.parentFolder) || Boolean(project.org) || hasSeveralRepos(project)) &&
  hostedRepos(project).length > 1;

/** The repository the Overview and Releases follow among `repos`: the one picked, else the one-repo views', else the first. */
export const focusedAmong = (project: Project, repos: Service[]): Service | null =>
  repos.find((s) => s.id === project.repoFocus) ??
  repos.find((s) => s.id === focusedService(project)?.id) ??
  repos[0] ??
  null;

/** The `Hint:` lines of a clone's error, and the rest. */
export function splitHints(error: string): { hints: string[]; log: string } {
  const lines = error.split('\n');
  const hints = lines.filter((l) => l.startsWith('Hint: ')).map((l) => l.slice('Hint: '.length));
  const log = lines
    .filter((l) => !l.startsWith('Hint: '))
    .join('\n')
    .trim();
  return { hints, log };
}
