import { useSyncExternalStore } from 'react';

import type { Project } from './api';
import { githubRepos } from './repos';

/** A GitHub pull request named by its link: `github.com/<owner>/<repo>/pull/<number>`, whatever its tail. */
export type PullRef = { owner: string; repo: string; number: number; url: string };

const NAME = /^[\w.-]+$/;

/** The pull request a link names (with or without `https://`, `/files`, `#discussion…`), or null for another text. */
export function parsePullUrl(text: string): PullRef | null {
  const found = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#]\S*)?$/i.exec(
    text.trim(),
  );
  if (!found) return null;
  const [, owner = '', repo = '', number = ''] = found;
  if (!NAME.test(owner) || !NAME.test(repo) || Number(number) <= 0) return null;
  return { owner, repo, number: Number(number), url: `https://github.com/${owner}/${repo}/pull/${number}` };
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
  return projects.find((p) => githubRepos(p).some((s) => s.repo?.path.toLowerCase() === path)) ?? null;
}

// The pull request shown in AVA's dialog, over whatever view is on screen.
let shown: { url: string; projectId: string | null } | null = null;
const listeners = new Set<() => void>();

/** Opens a pull request in AVA (its header, reviews, Approve and Merge). */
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
