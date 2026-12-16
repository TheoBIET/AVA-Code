import type { RepoProvider } from './api';

/**
 * GitHub and GitLab side by side: the forge a project, a service or a link lives on, and the words for it. Where the
 * forge is known, its own words (pull request #12, merge request !12); where it is not, words that fit both.
 */
export type Forge = 'github' | 'gitlab';

/** A repository's provider as a forge: GitHub Enterprise is GitHub's. */
export const forgeOfProvider = (provider: RepoProvider): Forge => (provider === 'gitlab' ? 'gitlab' : 'github');

/** What the forge of a project is read from: its services' repositories and the organization it follows. */
type Hosted = {
  services: readonly { repo: { provider: RepoProvider } | null }[];
  org?: { provider: Forge } | null;
};

/** The forges a project's repositories (and the organization or group it follows) live on. */
export function forgesOf(project: Hosted): Forge[] {
  const found = new Set<Forge>();
  for (const s of project.services) if (s.repo) found.add(forgeOfProvider(s.repo.provider));
  if (project.org) found.add(project.org.provider);
  return (['github', 'gitlab'] as const).filter((f) => found.has(f));
}

/** The project's forge when all its repositories live on one; null when none or both. */
export function projectForge(project: Hosted): Forge | null {
  const forges = forgesOf(project);
  return forges.length === 1 ? (forges[0] ?? null) : null;
}

/** "GitHub", "GitLab", or "GitHub or GitLab" when the forge is not known. */
export function forgeName(forge: Forge | null | undefined): string {
  if (forge === 'github') return 'GitHub';
  if (forge === 'gitlab') return 'GitLab';
  return 'GitHub or GitLab';
}

const CHANGE = { github: 'pull request', gitlab: 'merge request', any: 'pull or merge request' } as const;

/** "pull request", "merge request", or "pull or merge request" when the forge is not known. */
export function changeNoun(forge: Forge | null | undefined, { plural = false, capital = false } = {}): string {
  let word: string = CHANGE[forge ?? 'any'];
  if (plural) word = forge ? `${word}s` : 'pull or merge requests';
  return capital ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/** The forge every one of these is on, or null when they differ or there are none. */
export function commonForge(forges: Iterable<Forge>): Forge | null {
  const found = new Set(forges);
  return found.size === 1 ? ([...found][0] ?? null) : null;
}

/** "PR", "MR", or "PR/MR" when the forge is not known. */
export function changeShort(forge: Forge | null | undefined): string {
  if (forge === 'github') return 'PR';
  if (forge === 'gitlab') return 'MR';
  return 'PR/MR';
}

/** "PR #12" on GitHub, "MR !12" on GitLab, "#12" when the forge is not known. */
export function changeRef(forge: Forge | null | undefined, number: number): string {
  if (forge === 'gitlab') return `MR !${number}`;
  if (forge === 'github') return `PR #${number}`;
  return `#${number}`;
}

/** "organization", "group", or "organization or group" when the forge is not known. */
export function orgNoun(forge: Forge | null | undefined): string {
  if (forge === 'github') return 'organization';
  if (forge === 'gitlab') return 'group';
  return 'organization or group';
}

/** The forge a pull request's, merge request's or repository's link points to, or null for another link. */
export function forgeOfUrl(url: string | null | undefined): Forge | null {
  if (!url) return null;
  if (/\/-\/merge_requests\/\d+/.test(url) || /^(?:https?:\/\/)?(?:[\w-]+\.)*gitlab\.[a-z.]+\//i.test(url)) {
    return 'gitlab';
  }
  if (/^(?:https?:\/\/)?(?:www\.)?github\.com\//i.test(url) || /\/pull\/\d+(?:[/?#]|$)/.test(url)) return 'github';
  return null;
}
