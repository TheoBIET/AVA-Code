import { useSyncExternalStore } from 'react';

import type { Project } from './api';
import { githubRepos, hostedRepos } from './repos';

/**
 * A pull request named by its link: a GitHub one (`github.com/<owner>/<repo>/pull/<number>`) or a GitLab merge request
 * (`<host>/<group>/<project>/-/merge_requests/<number>`, on gitlab.com or a self-hosted instance), whatever its tail.
 * A GitLab project's `owner` is its namespace, `acme/platform`.
 */
export type PullRef = {
  provider: 'github' | 'gitlab';
  host: string;
  owner: string;
  repo: string;
  number: number;
  url: string;
};

const NAME = /^[\w.-]+$/;

/** How a pull request is named: `#12` on GitHub, `!12` for a GitLab merge request. */
export function pullLabel(pull: { url: string; number: number }): string {
  return `${isMergeRequestUrl(pull.url) ? '!' : '#'}${pull.number}`;
}

/** "pull request" or "merge request", as the link says. */
export function pullNoun(url: string): string {
  return isMergeRequestUrl(url) ? 'merge request' : 'pull request';
}

/** "#214" for a GitHub pull request's or issue's link, "!12" for a GitLab merge request's, else null. */
export function refOfUrl(url: string | null | undefined): string | null {
  const match = url ? /\/(pull|issues|merge_requests)\/(\d+)/.exec(url) : null;
  return match ? `${match[1] === 'merge_requests' ? '!' : '#'}${match[2]}` : null;
}

export function isMergeRequestUrl(url: string): boolean {
  return /\/-\/merge_requests\/\d+/.test(url);
}

/** A GitLab merge request's link, or null. */
function parseMergeRequestUrl(text: string): PullRef | null {
  const found =
    /^(?:https?:\/\/)?([a-z0-9.-]+(?::\d+)?)\/((?:[^/\s]+\/)+[^/\s]+)\/-\/merge_requests\/(\d+)(?:[/?#]\S*)?$/i.exec(
      text.trim(),
    );
  if (!found) return null;
  const [, rawHost = '', path = '', number = ''] = found;
  const host = rawHost.toLowerCase();
  const segments = path.split('/');
  if (host === 'github.com' || !host.includes('.') || segments.length < 2) return null;
  if (!segments.every((s) => NAME.test(s) && s !== '.' && s !== '..') || Number(number) <= 0) return null;
  const repo = segments.pop() ?? '';
  return {
    provider: 'gitlab',
    host,
    owner: segments.join('/'),
    repo,
    number: Number(number),
    url: `https://${host}/${path}/-/merge_requests/${number}`,
  };
}

/** The pull request a link names (with or without `https://`, `/files`, `#discussion…`), or null for another text. */
export function parsePullUrl(text: string): PullRef | null {
  const found = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#]\S*)?$/i.exec(
    text.trim(),
  );
  if (!found) return parseMergeRequestUrl(text);
  const [, owner = '', repo = '', number = ''] = found;
  if (!NAME.test(owner) || !NAME.test(repo) || Number(number) <= 0) return null;
  return {
    provider: 'github',
    host: 'github.com',
    owner,
    repo,
    number: Number(number),
    url: `https://github.com/${owner}/${repo}/pull/${number}`,
  };
}

/** The first pull request link in a text (a pasted line may carry more). */
export function findPullUrl(text: string): PullRef | null {
  for (const word of text.split(/\s+/)) {
    const pull = parsePullUrl(word);
    if (pull) return pull;
  }
  return null;
}

/** The project that has the pull request's repository among its services, or null. */
export function projectOfPull(projects: Project[], pull: PullRef): Project | null {
  const path = `${pull.owner}/${pull.repo}`.toLowerCase();
  if (pull.provider === 'gitlab') {
    return (
      projects.find((p) =>
        hostedRepos(p).some(
          (s) =>
            s.repo?.provider === 'gitlab' &&
            s.repo.host.toLowerCase() === pull.host &&
            s.repo.path.toLowerCase() === path,
        ),
      ) ?? null
    );
  }
  return projects.find((p) => githubRepos(p).some((s) => s.repo?.path.toLowerCase() === path)) ?? null;
}

// The pull request shown in AVA's dialog, over whatever view is on screen.
let shown: { url: string; projectId: string | null } | null = null;
const listeners = new Set<() => void>();

/** Opens a pull request (or a GitLab merge request) in AVA (its header, reviews, Approve and Merge). */
export function openPull(url: string, projectId: string | null = null) {
  shown = { url, projectId };
  for (const listener of listeners) listener();
}

export function closePull() {
  shown = null;
  for (const listener of listeners) listener();
}

export function useShownPull() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
  );
}
