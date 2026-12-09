import { Check, Lock, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { api, errorMessage, type GitHubRepo, type NewService } from '@/lib/api';
import { timeAgo } from '@/lib/time';

import { SkeletonList } from './Skeleton';
import { Button } from './ui';

type Props = {
  /** Repository URLs the project's services already link to: shown as added. */
  linkedUrls: Set<string>;
  onAdd: (services: NewService[]) => Promise<boolean>;
  onClose: () => void;
  onOpenSettings: () => void;
  connected: boolean;
};

/** The last list loaded, shown at once the next time the picker opens while a fresh one loads. */
let cachedRepos: GitHubRepo[] | null = null;

/** Picks GitHub repositories to turn into services, one service per repository, named after it. */
export function RepoPicker({ linkedUrls, onAdd, onClose, onOpenSettings, connected }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [repos, setRepos] = useState<GitHubRepo[] | null>(cachedRepos);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (!connected) return;
    let current = true;
    api.gitHubRepos().then(
      (list) => {
        cachedRepos = list;
        if (current) setRepos(list);
      },
      (e: unknown) => current && setError(errorMessage(e)),
    );
    return () => {
      current = false;
    };
  }, [connected, attempt]);

  function retry() {
    setError(null);
    setAttempt((n) => n + 1);
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (repos ?? []).filter((r) => q === '' || r.fullName.toLowerCase().includes(q));
  }, [repos, query]);

  function toggle(url: string) {
    setPicked((set) => {
      const next = new Set(set);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  }

  async function add() {
    const services = (repos ?? []).filter((r) => picked.has(r.url)).map((r) => ({ name: r.name, repoUrl: r.url }));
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
            <Search className="size-4 shrink-0 text-faint" />
            <input
              autoFocus
              aria-label="Search repositories"
              placeholder="Search repositories"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-full flex-1 bg-transparent text-sm focus:outline-none focus-visible:outline-none"
            />
          </div>

          <div className="h-[360px] overflow-y-auto p-1.5">
            {error && (
              <div className="flex items-start gap-3 px-3 py-2">
                <p className="flex-1 text-danger">{error}</p>
                <Button onClick={retry}>Try again</Button>
              </div>
            )}
            {!repos && !error && <SkeletonList rows={8} dense label="Loading your repositories" />}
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
                    {(selected || linked) && <Check className="size-3" strokeWidth={3} />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate">
                        <span className="text-muted">{repo.fullName.split('/')[0]}/</span>
                        <span className="font-medium">{repo.name}</span>
                      </span>
                      {repo.private && <Lock className="size-3.5 shrink-0 text-faint" aria-label="Private" />}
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
          <h2 className="font-medium">Connect GitHub first</h2>
          <p className="text-muted">Link your GitHub account in Settings to pick repositories from it.</p>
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

function pushedLabel(repo: GitHubRepo): string {
  return repo.pushedAt ? timeAgo(repo.pushedAt) : '';
}
