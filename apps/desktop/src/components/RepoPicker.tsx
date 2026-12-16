import { CheckIcon, LockIcon, MagnifyingGlassIcon } from '@getnothing/icons';
import { useEffect, useMemo, useRef, useState } from 'react';

import { accountKey } from '@/lib/accounts';
import { api, errorMessage, type GitHubRepo, type NewService } from '@/lib/api';
import { forgeName } from '@/lib/forge';
import { timeAgo } from '@/lib/time';
import { useAccounts } from '@/lib/useAccounts';

import { GitHubMark } from './GitHubMark';
import { GitLabMark } from './GitLabMark';
import { SkeletonList } from './Skeleton';
import { Tabs } from './Tabs';
import { Button } from './ui';

type Props = {
  /** Repository URLs the project's services already link to: shown as added. */
  linkedUrls: Set<string>;
  onAdd: (services: NewService[]) => Promise<boolean>;
  onClose: () => void;
  onOpenSettings: () => void;
  /** Where to pick from: GitHub, or GitLab on one of the linked hosts; the primary account's by default. */
  provider?: 'github' | 'gitlab' | null;
  /** The GitLab host to start on; the first linked one by default. */
  host?: string | null;
  /** An organization's (or account's, or GitLab group's) repositories, rather than every one the user can reach. */
  owner?: string | null;
  /** Ticks them all at first, but the archived ones, the forks and those already added. */
  preselect?: boolean;
};

/** The last lists loaded, by provider, host and owner (`''` for the user's), shown at once while a fresh one loads. */
const cachedRepos = new Map<string, GitHubRepo[]>();

/**
 * Picks repositories to turn into services, one service per repository, named after it: from every connected account
 * (GitHub, each GitLab host), the primary one first, or from an organization's or group's.
 */
export function RepoPicker({
  linkedUrls,
  onAdd,
  onClose,
  onOpenSettings,
  provider = null,
  host: startHost = null,
  owner = null,
  preselect = false,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { accounts, primary, loading } = useAccounts();
  const [chosen, setChosen] = useState<string | null>(null);
  // The account picked in the tabs, else the one asked for ("From GitHub", an organization's forge: never another
  // forge's in its place, "Connect … first" without one), else the primary one.
  const askedGitLab =
    accounts.find((a) => a.key === accountKey('gitlab', startHost ?? '')) ?? accounts.find((a) => a.forge === 'gitlab');
  const askedGitHub = accounts.find((a) => a.forge === 'github');
  const asked = { gitlab: askedGitLab, github: askedGitHub, none: undefined }[provider ?? 'none'];
  const account = (owner ? asked : (accounts.find((a) => a.key === chosen) ?? (provider ? asked : primary))) ?? null;
  const gitlab = account ? account.forge === 'gitlab' : provider === 'gitlab';
  const host = account?.forge === 'gitlab' ? account.host : null;
  // While the accounts load, the list's skeleton shows rather than "Connect … first".
  const connected = Boolean(account) || loading;
  const name = forgeName(account?.forge ?? provider);
  const sources = owner ? [] : accounts;
  // The organization's repositories, or every one the user can reach: services from elsewhere are welcome too.
  const [scope, setScope] = useState<string | null>(owner);
  const cacheKey = `${account?.key ?? ''}:${scope ?? ''}`;
  const ticking = preselect && scope !== null && scope === owner;
  const [repos, setRepos] = useState<GitHubRepo[] | null>(cachedRepos.get(cacheKey) ?? null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Set<string>>(() => (repos && ticking ? ticked(repos, linkedUrls) : new Set()));
  // Ticked for the user until they tick or untick one themselves.
  const touched = useRef(false);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (!account || (gitlab && !host)) return;
    let current = true;
    setRepos(cachedRepos.get(cacheKey) ?? null);
    let read: Promise<GitHubRepo[]>;
    if (host) read = scope ? api.gitLabGroupRepos(host, scope) : api.gitLabRepos(host);
    else read = scope ? api.gitHubOwnerRepos(scope) : api.gitHubRepos();
    setError(null);
    read.then(
      (list) => {
        cachedRepos.set(cacheKey, list);
        if (!current) return;
        setRepos(list);
        if (ticking && !touched.current) setPicked(ticked(list, linkedUrls));
      },
      (e: unknown) => current && setError(errorMessage(e)),
    );
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the added ones are read when the list comes
  }, [account?.key, attempt, scope, cacheKey, ticking, host, gitlab]);

  function retry() {
    setError(null);
    setAttempt((n) => n + 1);
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (repos ?? []).filter((r) => q === '' || r.fullName.toLowerCase().includes(q));
  }, [repos, query]);

  function toggle(url: string) {
    touched.current = true;
    setPicked((set) => {
      const next = new Set(set);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  }

  async function add() {
    // Picked in either list: the organization's and all of the user's.
    const known = new Map([...cachedRepos.values(), repos ?? []].flat().map((r) => [r.url, r]));
    const services = [...picked].flatMap((url) => {
      const r = known.get(url);
      return r ? [{ name: r.name, repoUrl: r.url }] : [];
    });
    setAdding(true);
    const ok = await onAdd(services);
    setAdding(false);
    if (ok) onClose();
  }

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && onClose()}
      className="m-auto mt-[12vh] w-[min(560px,90vw)] overflow-hidden rounded-xl border border-border-strong bg-panel p-0 text-foreground shadow-[0_16px_48px_rgb(0_0_0/0.3)] backdrop:bg-black/40"
    >
      {connected ? (
        <>
          <div className="flex h-12 items-center gap-2.5 border-b border-border px-4">
            <MagnifyingGlassIcon className="size-4 shrink-0 text-faint" />
            <input
              autoFocus
              aria-label="Search repositories"
              placeholder={scope ? `Search the repositories of ${scope}` : 'Search repositories'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-full flex-1 bg-transparent text-sm focus:outline-none focus-visible:outline-none"
            />
            {sources.length > 1 && (
              <Tabs
                label="Account"
                value={account?.key ?? ''}
                options={sources.map((a) => ({
                  id: a.key,
                  label: a.forge === 'gitlab' && a.host !== 'gitlab.com' ? a.host : forgeName(a.forge),
                  icon: a.forge === 'gitlab' ? GitLabMark : GitHubMark,
                }))}
                onChange={(id) => setChosen(id)}
              />
            )}
            {owner && (
              <Tabs
                label="Whose repositories"
                value={scope ?? ''}
                options={[
                  { id: owner, label: owner },
                  { id: '', label: 'All' },
                ]}
                onChange={(id) => setScope(id || null)}
              />
            )}
          </div>

          <div className="h-[360px] overflow-y-auto p-1.5">
            {error && (
              <div className="flex items-start gap-3 px-3 py-2">
                <p className="flex-1 text-danger">{error}</p>
                <Button onClick={retry}>Try again</Button>
              </div>
            )}
            {!repos && !error && <SkeletonList rows={8} dense label={`Loading your ${name} repositories`} />}
            {repos && shown.length === 0 && <p className="px-3 py-2 text-muted">No repository matches “{query}”.</p>}
            {shown.map((repo) => {
              const linked = linkedUrls.has(repo.url);
              const selected = picked.has(repo.url);
              return (
                <button
                  key={repo.url}
                  type="button"
                  disabled={linked}
                  aria-pressed={selected}
                  onClick={() => toggle(repo.url)}
                  className={`flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left transition-colors duration-100 disabled:opacity-50 ${
                    selected ? 'bg-active' : 'enabled:hover:bg-hover'
                  }`}
                >
                  <span
                    className={`grid size-4 shrink-0 place-items-center rounded border ${
                      selected || linked ? 'border-accent bg-accent text-on-accent' : 'border-border-strong'
                    }`}
                  >
                    {(selected || linked) && <CheckIcon className="size-3" variant="bold" />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate">
                        {/* A GitLab project sits in groups and subgroups: all of them before its own name. */}
                        <span className="text-muted">{repo.fullName.slice(0, repo.fullName.lastIndexOf('/') + 1)}</span>
                        <span className="font-medium">{repo.fullName.slice(repo.fullName.lastIndexOf('/') + 1)}</span>
                      </span>
                      {repo.private && <LockIcon className="size-3.5 shrink-0 text-faint" title="Private" />}
                      {repo.archived && <Tag>Archived</Tag>}
                      {repo.fork && <Tag>Fork</Tag>}
                    </span>
                    {repo.description && <span className="truncate text-xs text-muted">{repo.description}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-muted">{linked ? 'Added' : pushedLabel(repo)}</span>
                </button>
              );
            })}
          </div>

          <div className="flex h-12 items-center gap-2 border-t border-border px-4">
            <span className="text-muted tabular-nums">
              {picked.size === 0 ? 'Each repository becomes a service named after it.' : `${picked.size} selected`}
              {ticking && picked.size > 0 && <span className="text-faint"> · archived and forks left out</span>}
            </span>
            <Button variant="ghost" className="ml-auto" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={picked.size === 0 || adding} onClick={() => void add()}>
              {picked.size > 1 ? `Add ${picked.size} services` : 'Add service'}
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-col items-start gap-3 p-5">
          <h2 className="font-medium">Connect {name} first</h2>
          <p className="text-muted">
            {provider
              ? `Link your ${name} account in Settings to pick repositories from it.`
              : 'Link your GitHub or GitLab account in Settings to pick repositories from it.'}
          </p>
          <div className="flex gap-2 self-end">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" onClick={onOpenSettings}>
              Open settings
            </Button>
          </div>
        </div>
      )}
    </dialog>
  );
}

/** Every repository but the archived ones, the forks and those already added. */
function ticked(repos: GitHubRepo[], linked: Set<string>): Set<string> {
  return new Set(repos.filter((r) => !r.archived && !r.fork && !linked.has(r.url)).map((r) => r.url));
}

function Tag({ children }: { children: string }) {
  return (
    <span className="shrink-0 rounded-chip bg-hover px-1.5 text-[11px] leading-[18px] text-muted">{children}</span>
  );
}

function pushedLabel(repo: GitHubRepo): string {
  return repo.pushedAt ? timeAgo(repo.pushedAt) : '';
}
