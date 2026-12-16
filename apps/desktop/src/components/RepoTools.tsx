import { ArrowRightIcon, CheckIcon, CopyIcon, DownloadSimpleIcon, FolderIcon, FolderPlusIcon } from '@getnothing/icons';
import { useEffect, useMemo, useState } from 'react';

import { followLabel } from '@/lib/accounts';
import { api, type FolderPlan, type GitHubRepo, type Project } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { shortPath } from '@/lib/format';
import { notify } from '@/lib/notify';
import { MACHINE } from '@/lib/platform';
import { clonedServices, focusedService, missingClones, splitHints } from '@/lib/repos';
import { useAccounts } from '@/lib/useAccounts';
import type { ProjectActions } from '@/lib/useProjects';

import { ProviderMark } from './GitLabMark';
import { OwnerList, type OwnerRef } from './NewProjectDialog';
import { Sheet } from './SessionsView';
import { Tabs } from './Tabs';
import { Button } from './ui';

/**
 * A project of several repositories whose folder is one of them: the parent folder proposed as the project's, with
 * what becomes of each clone. Nothing moves on disk.
 */
export function FolderPlanDialog({
  project,
  actions,
  onClose,
}: {
  project: Project;
  actions: ProjectActions;
  onClose: () => void;
}) {
  const [plan, setPlan] = useState<FolderPlan | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api.folderPlan(project.id).then(
      (p) => live && setPlan(p),
      (e: unknown) => {
        notify.error('Couldn’t plan the folder', e);
        onClose();
      },
    );
    return () => {
      live = false;
    };
  }, [project.id, onClose]);

  const target = path ?? plan?.proposed ?? '';
  async function apply() {
    setBusy(true);
    const ok = await actions.setProjectFolder(project.id, target);
    setBusy(false);
    if (ok) onClose();
  }

  return (
    <Sheet title="Use a parent folder" onClose={onClose} onSubmit={() => void apply()}>
      <p className="-mt-2 text-muted">
        The project holds several repositories: its folder can hold their clones side by side, so agents, skills and the
        Code tab see them all. Nothing moves on disk.
      </p>
      {plan ? (
        <>
          <div className="flex flex-col gap-1.5 rounded-plate bg-panel px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--color-border)]">
            <span className="text-xs text-muted">The project’s folder</span>
            <span className="flex min-w-0 items-center gap-2 font-mono text-xs">
              <span className="truncate text-muted" title={plan.current ?? undefined}>
                {plan.current ? shortPath(plan.current) : 'None'}
              </span>
              <ArrowRightIcon className="size-3.5 shrink-0 text-faint" />
              <span className="truncate text-foreground" title={target}>
                {shortPath(target)}
              </span>
              {plan.create && !path && <span className="shrink-0 font-sans text-faint">new</span>}
            </span>
          </div>
          <ul className="flex flex-col rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)] [&>*+*]:shadow-[0_-1px_0_var(--color-border)]">
            {plan.repos.map((r) => {
              let where = `Not on this ${MACHINE}: clone it in later`;
              if (r.folder !== null) {
                where = `Stays in ${shortPath(r.folder)}${r.folder.startsWith(`${target}/`) ? '' : ', outside'}`;
              }
              return (
                <li key={r.serviceId} className="flex items-center gap-3 px-3.5 py-2">
                  <FolderIcon className="size-3.5 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
                  <span className="truncate text-xs text-muted" title={r.folder ?? undefined}>
                    {where}
                  </span>
                </li>
              );
            })}
          </ul>
          {plan.repos.some((r) => r.folder !== null && !r.folder.startsWith(`${target}/`)) && (
            <p className="text-xs text-muted">
              A clone outside the folder keeps its sessions and Source control; move it in to have agents see it.
            </p>
          )}
        </>
      ) : (
        <p className="text-muted">Reading the folders…</p>
      )}
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          className="-ml-2"
          disabled={!plan}
          onClick={() =>
            void api.pickFolder(target || null).then(
              (picked) => picked && setPath(picked),
              (e: unknown) => notify.error('Couldn’t open the folder picker', e),
            )
          }
        >
          <FolderPlusIcon className="size-3.5" /> Another folder…
        </Button>
        <Button className="ml-auto" onClick={onClose}>
          Not now
        </Button>
        <Button type="submit" variant="primary" disabled={!plan || busy || target === plan.current}>
          {busy ? 'Saving…' : 'Use this folder'}
        </Button>
      </div>
    </Sheet>
  );
}

/** Picks the GitHub organization (or account), or the GitLab group, the project follows; its repositories are offered
 * next. */
export function FollowOrgDialog({
  onFollow,
  onOpenSettings,
  onClose,
}: {
  onFollow: (owner: OwnerRef) => Promise<unknown>;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const [login, setLogin] = useState<OwnerRef | null>(null);
  const [busy, setBusy] = useState(false);
  const title = followLabel(useAccounts().accounts);
  return (
    <Sheet
      title={title}
      onClose={onClose}
      onSubmit={() => {
        if (!login) return;
        setBusy(true);
        void onFollow(login).finally(() => setBusy(false));
      }}
    >
      <p className="-mt-2 text-muted">
        Its repositories are listed to add as services. Repositories it makes later show on the overview, to add if you
        want: nothing comes in on its own.
      </p>
      <OwnerList value={login} onChange={setLogin} onOpenSettings={onOpenSettings} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!login || busy}>
          Follow
        </Button>
      </div>
    </Sheet>
  );
}

/** The followed organization's (or GitLab group's) repositories, read once per visit and kept while the app runs. */
function useOrgRepos(org: Project['org']): GitHubRepo[] | null {
  const login = org?.login ?? null;
  const host = org?.provider === 'gitlab' ? (org.host ?? 'gitlab.com') : null;
  const key = `org-repos:${host ?? ''}:${login ?? ''}`;
  const [repos, setRepos] = useState<GitHubRepo[] | null>(() => (login ? peek<GitHubRepo[]>(key) : null));
  useEffect(() => {
    if (!login) return;
    let live = true;
    (host ? api.gitLabGroupRepos(host, login) : api.gitHubOwnerRepos(login)).then(
      (list) => live && setRepos(keep(key, list)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [login, host, key]);
  return login ? repos : null;
}

/**
 * Repositories the followed organization made since it was followed, not added nor dismissed: a quiet line under the
 * services, to add or to dismiss. Never added on their own.
 */
export function OrgSuggestions({ project, actions }: { project: Project; actions: ProjectActions }) {
  const org = project.org ?? null;
  const repos = useOrgRepos(org);
  const fresh = useMemo(() => {
    if (!org || !repos) return [];
    const added = new Set(project.services.flatMap((s) => (s.repo ? [s.repo.url.toLowerCase()] : [])));
    const dismissed = new Set(org.dismissed.map((n) => n.toLowerCase()));
    return repos.filter(
      (r) =>
        !r.archived &&
        !added.has(r.url.toLowerCase()) &&
        !dismissed.has(r.fullName.toLowerCase()) &&
        r.createdAt &&
        Date.parse(r.createdAt) > org.linkedAt,
    );
  }, [org, repos, project.services]);
  if (!org || fresh.length === 0) return null;
  const names = fresh.map((r) => r.name);
  return (
    <div className="mt-2 flex items-center gap-2.5 rounded-plate bg-plate-2 px-3.5 py-2 text-xs text-muted">
      <ProviderMark provider={org.provider} className="size-3.5! shrink-0" />
      <span className="min-w-0 flex-1 truncate" title={names.join(', ')}>
        {fresh.length === 1 ? 'A new repository' : `${fresh.length} new repositories`} in{' '}
        <span className="text-foreground">{org.login}</span>: {names.join(', ')}
      </span>
      <Button
        variant="ghost"
        className="h-6 px-2 text-xs"
        onClick={() =>
          void actions.addServices(
            project.id,
            fresh.map((r) => ({ name: r.name, repoUrl: r.url })),
          )
        }
      >
        Add
      </Button>
      <Button
        variant="ghost"
        className="h-6 px-2 text-xs"
        onClick={() =>
          void actions.dismissOrgRepos(
            project.id,
            fresh.map((r) => r.fullName),
          )
        }
      >
        Dismiss
      </Button>
    </div>
  );
}

/** A clone that failed: the service, and the backend's whole error (each way tried, what it said, hints). */
export type CloneFailure = { serviceId: string; name: string; error: string };

/**
 * Clones the repositories not on this Mac yet, one after the other, into the project's folder. The failures stay in
 * `failures` until dismissed, for `CloneFailures` to show whole.
 */
export function useCloning(project: Project, actions: ProjectActions) {
  const [cloning, setCloning] = useState<ReadonlySet<string>>(new Set());
  const [failures, setFailures] = useState<CloneFailure[]>([]);
  async function clone(ids: string[]) {
    setCloning((s) => new Set([...s, ...ids]));
    setFailures((list) => list.filter((f) => !ids.includes(f.serviceId)));
    const failed: CloneFailure[] = [];
    for (const id of ids) {
      const error = await actions.cloneService(project.id, id);
      if (error !== null) {
        const name = project.services.find((s) => s.id === id)?.name ?? 'The repository';
        failed.push({ serviceId: id, name, error });
      }
      setCloning((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    }
    if (failed.length > 0) setFailures((list) => [...list, ...failed]);
  }
  return { cloning, clone, missing: missingClones(project), failures, dismiss: () => setFailures([]) };
}

/**
 * Clones that failed, each error whole: what to do first, then every way tried with what git said, selectable, with
 * Copy (to paste in an issue). Retry clones them again.
 */
export function CloneFailures({
  failures,
  onRetry,
  onParentFolder,
  onClose,
}: {
  failures: CloneFailure[];
  onRetry: (ids: string[]) => void;
  /** The project's folder is a repository itself: offers to use a parent folder. */
  onParentFolder?: () => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const first = failures[0];
  if (!first) return null;
  function copy(key: string, text: string) {
    void navigator.clipboard.writeText(text);
    setCopied(key);
    window.setTimeout(() => setCopied(null), 1400);
  }
  const all = failures.map((f) => `${f.name}\n${f.error}`).join('\n\n');
  const parentFolder = onParentFolder && failures.some((f) => f.error.includes('is a repository itself'));
  return (
    <Sheet
      title={failures.length === 1 ? `Couldn’t clone ${first.name}` : `Couldn’t clone ${failures.length} repositories`}
      onClose={onClose}
      onSubmit={() => {
        onRetry(failures.map((f) => f.serviceId));
        onClose();
      }}
    >
      <div className="-mx-1 flex max-h-[60vh] flex-col gap-4 overflow-y-auto px-1">
        {failures.map((f) => {
          const { hints, log } = splitHints(f.error);
          return (
            <section key={f.serviceId} className="flex flex-col gap-2">
              {failures.length > 1 && <h3 className="text-xs font-medium text-foreground">{f.name}</h3>}
              {hints.length > 0 && (
                <ul className="flex flex-col gap-1 text-[13px] text-foreground">
                  {hints.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              )}
              <div className="relative">
                <pre className="max-h-64 overflow-auto rounded-plate bg-panel px-3 py-2.5 pr-9 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted shadow-[inset_0_0_0_1px_var(--color-border)] select-text">
                  {log}
                </pre>
                <button
                  type="button"
                  aria-label="Copy the error"
                  title="Copy the error"
                  onClick={() => copy(f.serviceId, f.error)}
                  className="absolute top-1.5 right-1.5 grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
                >
                  {copied === f.serviceId ? (
                    <CheckIcon className="size-3.5 text-success" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                </button>
              </div>
            </section>
          );
        })}
      </div>
      <div className="flex items-center gap-2">
        <Button variant="ghost" className="-ml-2" onClick={() => copy('all', all)}>
          {copied === 'all' ? <CheckIcon className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}{' '}
          {failures.length === 1 ? 'Copy' : 'Copy all'}
        </Button>
        {parentFolder && (
          <Button
            onClick={() => {
              onClose();
              onParentFolder();
            }}
          >
            Use a parent folder…
          </Button>
        )}
        <Button className="ml-auto" onClick={onClose}>
          Close
        </Button>
        <Button type="submit" variant="primary">
          Retry
        </Button>
      </div>
    </Sheet>
  );
}

/** The "All repositories" choice of a view, kept per project on this Mac; picking one repository turns it off. */
export function useAllRepos(projectId: string, view: 'overview' | 'releases', initial: boolean) {
  const key = `ava.allRepos.${view}.${projectId}`;
  const [all, setAll] = useState(() => {
    const saved = localStorage.getItem(key);
    return saved === null ? initial : saved === '1';
  });
  const change = (on: boolean) => {
    setAll(on);
    localStorage.setItem(key, on ? '1' : '0');
  };
  return [all, change] as const;
}

/**
 * Where a view shows one repository at a time (Source control, Releases): the repository it follows, picked among the
 * clones. Nothing for a project of one repository. With `all`, an "All repositories" choice comes first.
 */
export function RepoSwitcher({
  project,
  actions,
  services,
  all,
  focus: given,
}: {
  project: Project;
  actions: ProjectActions;
  /** The services to offer, the clones by default. */
  services?: Project['services'];
  all?: { on: boolean; onChange: (on: boolean) => void };
  /** The one picked, when not the project's (a multi-repo session's member in focus); `null`, the first. */
  focus?: string | null;
}) {
  const options = services ?? clonedServices(project);
  if (options.length < 2) return null;
  const focus = given !== undefined ? given : (project.repoFocus ?? focusedService(project)?.id);
  const current = options.find((s) => s.id === focus) ?? options[0];
  return (
    <Tabs
      label="Repository"
      value={all?.on ? ALL : (current?.id ?? '')}
      options={[
        ...(all ? [{ id: ALL, label: 'All repositories' }] : []),
        ...options.map((s) => ({ id: s.id, label: s.name })),
      ]}
      onChange={(id) => {
        if (id === ALL) return all?.onChange(true);
        all?.onChange(false);
        void actions.setRepoFocus(project.id, id);
      }}
    />
  );
}

const ALL = '@all';

/** "Clone" on a service not on this Mac yet. */
export function CloneButton({ busy, onClone }: { busy: boolean; onClone: () => void }) {
  return (
    <Button variant="ghost" className="h-6 px-2 text-xs" disabled={busy} onClick={onClone}>
      <DownloadSimpleIcon className="size-3.5!" /> {busy ? 'Cloning…' : 'Clone'}
    </Button>
  );
}
