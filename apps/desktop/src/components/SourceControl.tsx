import {
  ArrowDownIcon,
  ArrowUUpLeftIcon,
  ArrowUpIcon,
  ArrowsClockwiseIcon,
  CaretRightIcon,
  CheckIcon,
  CloudArrowUpIcon,
  DotsThreeIcon,
  FileTextIcon,
  GitBranchIcon,
  GitMergeIcon,
  MinusIcon,
  PlusIcon,
} from '@getnothing/icons';
import { type MouseEvent as ReactMouseEvent, type ReactNode, useCallback, useEffect, useState } from 'react';

import { type Project, type Scm, type ScmAction, type ScmBranch, type ScmChange, api, errorMessage } from '@/lib/api';
import { parseConflicts } from '@/lib/conflicts';
import { baseName } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import { MACHINE } from '@/lib/platform';
import { clonedServices } from '@/lib/repos';
import type { ProjectActions } from '@/lib/useProjects';

import { CommitBox } from './CommitBox';
import { FileIcon } from './FileExplorer';
import { CommitGraph, type CommitTarget, SideSection, useSectionOpen } from './GitHistory';
import { useOverlay } from './Overlay';
import { RepoSwitcher } from './RepoTools';
import { Skeleton } from './Skeleton';
import { IconButton } from './ui';

const TONES: Record<string, string> = {
  M: 'text-warning',
  A: 'text-success',
  U: 'text-success',
  R: 'text-success',
  D: 'text-danger',
  C: 'text-danger',
};

const LABELS: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  U: 'Untracked',
  R: 'Renamed',
  D: 'Deleted',
  C: 'Conflict',
};

type Section = 'conflicts' | 'staged' | 'changes';

/** What a failed action's toast says. */
const FAILED: Record<string, string> = {
  stage: 'Couldn’t stage the changes',
  unstage: 'Couldn’t unstage the changes',
  discard: 'Couldn’t discard the changes',
  checkout: 'Couldn’t switch branches',
  fetch: 'Couldn’t fetch',
  pull: 'Couldn’t pull',
  push: 'Couldn’t push',
  sync: 'Couldn’t sync the branch',
};

const without = (list: ScmChange[], paths: Set<string>) => list.filter((c) => !paths.has(c.path));
const byPath = (a: ScmChange, b: ScmChange) => a.path.localeCompare(b.path);

/** The lists as git will have them once the files are staged: an untracked file becomes an added one. */
function staging(scm: Scm, paths: string[]): Scm {
  const set = new Set(paths);
  const moved = [...scm.changes, ...scm.conflicts]
    .filter((c) => set.has(c.path))
    .map((c) => ({ ...c, letter: c.letter === 'U' ? 'A' : c.letter }));
  return {
    ...scm,
    changes: without(scm.changes, set),
    conflicts: without(scm.conflicts, set),
    staged: [...without(scm.staged, set), ...moved].sort(byPath),
  };
}

function unstaging(scm: Scm, paths: string[]): Scm {
  const set = new Set(paths);
  const moved = scm.staged
    .filter((c) => set.has(c.path))
    .map((c) => ({ ...c, letter: c.letter === 'A' ? 'U' : c.letter }));
  return { ...scm, staged: without(scm.staged, set), changes: [...without(scm.changes, set), ...moved].sort(byPath) };
}

/**
 * The Source control view, as VS Code's: the branch and its sync with the upstream, the commit, then the conflicts,
 * the staged changes and the other changes, each file with its actions. A click opens its diff.
 */
export function SourceControl({
  project,
  actions,
  refreshKey,
  pickBranch,
  showGraph,
  onChanged,
  onOpenChanges,
  onOpenFile,
  onOpenCommit,
  onOpenMerge,
  onMenu,
}: {
  project: Project;
  actions: ProjectActions;
  /** Changes whenever the folder or its git state may have moved: the view reads git again. */
  refreshKey: unknown;
  /** Changes when the branch picker is asked for (the status bar's branch). */
  pickBranch: number | null;
  /** Changes when the commit graph is asked for (the palette): it unfolds. */
  showGraph: number | null;
  /** After an action here: the explorer reads git again too. */
  onChanged: () => void;
  onOpenChanges: (path: string, staged: boolean) => void;
  onOpenFile: (path: string) => void;
  /** A file's change in one commit, from the graph. */
  onOpenCommit: (path: string, commit: CommitTarget) => void;
  /** A conflicted file in the merge editor. */
  onOpenMerge: (path: string) => void;
  onMenu: (event: ReactMouseEvent, path: string) => void;
}) {
  const { openMenu, choose } = useOverlay();
  const [graphOpen, toggleGraph, setGraphOpen] = useSectionOpen('ava.scm.graph', false);
  useEffect(() => {
    if (showGraph !== null) setGraphOpen(true);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only a new request unfolds it
  }, [showGraph]);
  const [scm, setScm] = useState<Scm | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [folded, setFolded] = useState<Set<Section>>(new Set());
  const [branching, setBranching] = useState(false);
  useEffect(() => {
    if (pickBranch !== null) setBranching(true);
  }, [pickBranch]);

  const load = useCallback(() => {
    api.scmStatus(project.id).then(setScm, () => setScm(null));
  }, [project.id]);
  // One repository at a time, picked here; a session open is its own repository, and a multi-repo session's are its
  // own repositories.
  const group = project.sessionGroups?.find((g) => g.path === project.workspace) ?? null;
  const groupServices = group
    ? project.services.filter((s) => project.sessions?.some((m) => m.groupId === group.id && m.serviceId === s.id))
    : [];
  let switcher: ReactNode = null;
  if (!project.workspace) switcher = <RepoSwitcher project={project} actions={actions} />;
  else if (group)
    switcher = (
      <RepoSwitcher project={project} actions={actions} services={groupServices} focus={group.focus ?? null} />
    );
  // Read again when another repository is picked, in a project of several or a multi-repo session.
  useEffect(() => load(), [load, refreshKey, project.repoFocus, group?.focus]);

  /**
   * Runs a git action, then reads the state again. Staging, unstaging and discarding show at once (`guess`); a failure
   * says why in a toast, with Retry, and git's state, read again, puts the lists back.
   */
  async function run(label: string, action: () => Promise<unknown>, guess?: (scm: Scm) => Scm) {
    if (!guess) setBusy(label);
    await optimistic({
      apply: () => guess && setScm((s) => s && guess(s)),
      call: action,
      error: FAILED[label] ?? 'Git refused the change',
    });
    if (!guess) setBusy(null);
    load();
    onChanged();
  }

  const sync = (action: ScmAction) => run(action, () => api.scmSync(project.id, action));
  const stage = (paths: string[]) =>
    run(
      'stage',
      () => api.scmStage(project.id, paths),
      (s) => staging(s, paths),
    );
  const unstage = (paths: string[]) =>
    run(
      'unstage',
      () => api.scmUnstage(project.id, paths),
      (s) => unstaging(s, paths),
    );

  /** `git add` on conflicted files, after a word when conflict markers are still in them (on disk). */
  async function markResolved(paths: string[]) {
    const counts = await Promise.all(
      paths.map(async (path) => {
        const file = await api.readFile(project.id, path).catch(() => null);
        return file?.text ? parseConflicts(file.text).length : 0;
      }),
    );
    const left = counts.reduce((sum, n) => sum + n, 0);
    if (left > 0) {
      const one = paths.length === 1 ? paths[0] : null;
      const choice = await choose({
        title: `${one ? baseName(one) : `${paths.length} files`} still ${left === 1 ? 'has a conflict' : `have ${left} conflicts`}`,
        body: 'The conflict markers are still in the saved file: git would commit them as they are.',
        choices: [{ id: 'stage', label: 'Mark resolved anyway' }],
      });
      if (choice !== 'stage') return;
    }
    await stage(paths);
  }

  async function discard(changes: ScmChange[]) {
    if (changes.length === 0) return;
    const fresh = changes.filter((c) => c.letter === 'U').length;
    const one = changes.length === 1 ? changes[0] : null;
    const choice = await choose({
      title: one ? `Discard the changes to ${baseName(one.path)}?` : `Discard ${changes.length} changes?`,
      body:
        fresh > 0
          ? `This cannot be undone here. ${one ? 'This new file goes' : `${fresh} new files go`} to the Trash.`
          : 'This cannot be undone.',
      choices: [{ id: 'discard', label: 'Discard', danger: true }],
    });
    if (choice !== 'discard') return;
    const paths = new Set(changes.map((c) => c.path));
    await run(
      'discard',
      () => api.scmDiscard(project.id, [...paths]),
      (s) => ({ ...s, changes: without(s.changes, paths) }),
    );
  }

  if (scm === undefined) return null;
  if (scm === null) {
    return (
      <div className="flex flex-col gap-1.5 px-2">
        {switcher}
        <p className="px-1 py-2 text-xs text-muted">
          {project.parentFolder && clonedServices(project).length === 0
            ? `None of the project’s repositories is on this ${MACHINE} yet: clone them from the overview.`
            : 'This folder is not a git repository.'}
        </p>
      </div>
    );
  }

  const total = scm.staged.length + scm.changes.length + scm.conflicts.length;
  const fold = (section: Section) =>
    setFolded((f) => {
      const next = new Set(f);
      if (!next.delete(section)) next.add(section);
      return next;
    });

  function moreMenu(event: ReactMouseEvent) {
    openMenu(event, [
      { label: 'Fetch', icon: ArrowsClockwiseIcon, onSelect: () => void sync('fetch') },
      { label: 'Pull', icon: ArrowDownIcon, onSelect: () => void sync('pull'), disabled: !scm?.upstream },
      { label: 'Push', icon: ArrowUpIcon, onSelect: () => void sync('push') },
      'separator',
      {
        label: 'Stage all changes',
        icon: PlusIcon,
        disabled: !scm?.changes.length,
        onSelect: () => void stage((scm?.changes ?? []).map((c) => c.path)),
      },
      {
        label: 'Unstage all changes',
        icon: MinusIcon,
        disabled: !scm?.staged.length,
        onSelect: () => void unstage((scm?.staged ?? []).map((c) => c.path)),
      },
      {
        label: 'Discard all changes',
        icon: ArrowUUpLeftIcon,
        danger: true,
        disabled: !scm?.changes.length,
        onSelect: () => void discard(scm?.changes ?? []),
      },
    ]);
  }

  let syncLabel = `Up to date with ${scm.upstream}`;
  if (!scm.upstream) syncLabel = 'Publish the branch';
  else if (scm.ahead || scm.behind) syncLabel = `Sync: pull ${scm.behind}, push ${scm.ahead}`;
  const syncing = busy === 'sync' || busy === 'push' || busy === 'pull' || busy === 'fetch';
  let syncIcon = (
    <>
      <span className="flex items-center">
        <ArrowDownIcon className="size-3.5" />
        {scm.behind}
      </span>
      <span className="flex items-center">
        <ArrowUpIcon className="size-3.5" />
        {scm.ahead}
      </span>
    </>
  );
  if (!scm.upstream) syncIcon = <CloudArrowUpIcon className="size-4" />;
  if (syncing) syncIcon = <ArrowsClockwiseIcon className="size-3.5 animate-spin" />;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {switcher && <div className="shrink-0 overflow-x-auto px-2 pb-1.5">{switcher}</div>}
      <div className="relative flex shrink-0 items-center gap-1 px-2 pb-1.5">
        <button
          type="button"
          title="Switch or create a branch"
          onClick={() => setBranching((b) => !b)}
          className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-[13px] hover:bg-hover"
        >
          <GitBranchIcon className="size-4 shrink-0 text-muted" />
          <span className="truncate font-medium">{scm.branch ?? 'Detached HEAD'}</span>
        </button>
        {scm.branch && (
          <button
            type="button"
            title={syncLabel}
            aria-label={syncLabel}
            disabled={busy !== null}
            onClick={() => void sync(scm.upstream ? 'sync' : 'push')}
            className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted tabular-nums hover:bg-hover hover:text-foreground disabled:opacity-60"
          >
            {syncIcon}
          </button>
        )}
        <IconButton label="More actions" size="sm" onClick={moreMenu}>
          <DotsThreeIcon className="size-4" />
        </IconButton>
        {branching && (
          <BranchPicker
            projectId={project.id}
            onClose={() => setBranching(false)}
            onPick={(name, create) => {
              setBranching(false);
              void run('checkout', () => api.scmCheckout(project.id, name, create));
            }}
          />
        )}
      </div>

      {total > 0 && (
        <CommitBox
          projectId={project.id}
          staged={scm.staged.length}
          changes={scm.changes.length}
          canAmend={scm.hasCommits}
          onCommitted={(push) => {
            load();
            onChanged();
            if (push) void sync(scm.upstream ? 'sync' : 'push');
          }}
        />
      )}

      {total === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-muted">
          No changes: the working tree matches the last commit.
        </p>
      ) : (
        <div aria-label="Changes" className="min-h-0 flex-1 overflow-auto pb-2">
          {scm.conflicts.length > 0 && (
            <Group
              title="Merge conflicts"
              items={scm.conflicts}
              folded={folded.has('conflicts')}
              onFold={() => fold('conflicts')}
              actions={
                scm.conflicts.length > 1 ? (
                  <IconButton
                    label="Mark all resolved (stage)"
                    size="sm"
                    onClick={() => void markResolved(scm.conflicts.map((c) => c.path))}
                  >
                    <CheckIcon className="size-3.5" />
                  </IconButton>
                ) : null
              }
              row={(change) => (
                <Row
                  key={change.path}
                  change={change}
                  onOpen={() => onOpenMerge(change.path)}
                  onMenu={(e) => onMenu(e, change.path)}
                  actions={
                    <>
                      <IconButton label="Open the file" size="sm" onClick={() => onOpenFile(change.path)}>
                        <FileTextIcon className="size-3.5" />
                      </IconButton>
                      <IconButton label="Open in the merge editor" size="sm" onClick={() => onOpenMerge(change.path)}>
                        <GitMergeIcon className="size-3.5" />
                      </IconButton>
                      <IconButton
                        label="Mark resolved (stage)"
                        size="sm"
                        onClick={() => void markResolved([change.path])}
                      >
                        <CheckIcon className="size-3.5" />
                      </IconButton>
                    </>
                  }
                />
              )}
            />
          )}
          {scm.staged.length > 0 && (
            <Group
              title="Staged changes"
              items={scm.staged}
              folded={folded.has('staged')}
              onFold={() => fold('staged')}
              actions={
                <IconButton label="Unstage all" size="sm" onClick={() => void unstage(scm.staged.map((c) => c.path))}>
                  <MinusIcon className="size-3.5" />
                </IconButton>
              }
              row={(change) => (
                <Row
                  key={change.path}
                  change={change}
                  onOpen={() => onOpenChanges(change.path, true)}
                  onMenu={(e) => onMenu(e, change.path)}
                  actions={
                    <>
                      {change.letter !== 'D' && (
                        <IconButton label="Open the file" size="sm" onClick={() => onOpenFile(change.path)}>
                          <FileTextIcon className="size-3.5" />
                        </IconButton>
                      )}
                      <IconButton label="Unstage" size="sm" onClick={() => void unstage([change.path])}>
                        <MinusIcon className="size-3.5" />
                      </IconButton>
                    </>
                  }
                />
              )}
            />
          )}
          {scm.changes.length > 0 && (
            <Group
              title="Changes"
              items={scm.changes}
              folded={folded.has('changes')}
              onFold={() => fold('changes')}
              actions={
                <>
                  <IconButton label="Discard all changes" size="sm" onClick={() => void discard(scm.changes)}>
                    <ArrowUUpLeftIcon className="size-3.5" />
                  </IconButton>
                  <IconButton
                    label="Stage all changes"
                    size="sm"
                    onClick={() => void stage(scm.changes.map((c) => c.path))}
                  >
                    <PlusIcon className="size-3.5" />
                  </IconButton>
                </>
              }
              row={(change) => (
                <Row
                  key={change.path}
                  change={change}
                  onOpen={() => onOpenChanges(change.path, false)}
                  onMenu={(e) => onMenu(e, change.path)}
                  actions={
                    <>
                      {change.letter !== 'D' && (
                        <IconButton label="Open the file" size="sm" onClick={() => onOpenFile(change.path)}>
                          <FileTextIcon className="size-3.5" />
                        </IconButton>
                      )}
                      <IconButton label="Discard the changes" size="sm" onClick={() => void discard([change])}>
                        <ArrowUUpLeftIcon className="size-3.5" />
                      </IconButton>
                      <IconButton label="Stage" size="sm" onClick={() => void stage([change.path])}>
                        <PlusIcon className="size-3.5" />
                      </IconButton>
                    </>
                  }
                />
              )}
            />
          )}
        </div>
      )}
      {total === 0 && !graphOpen && <div className="flex-1" />}
      <SideSection
        title="Graph"
        detail={scm.branch ? null : 'detached HEAD'}
        open={graphOpen}
        onToggle={toggleGraph}
        grow
      >
        <CommitGraph projectId={project.id} refreshKey={refreshKey} onOpenCommit={onOpenCommit} />
      </SideSection>
    </div>
  );
}

/** A section of the list, with its count and its actions on the right, shown on hover. */
function Group({
  title,
  items,
  folded,
  onFold,
  actions,
  row,
}: {
  title: string;
  items: ScmChange[];
  folded: boolean;
  onFold: () => void;
  actions: React.ReactNode;
  row: (change: ScmChange) => React.ReactNode;
}) {
  const sorted = [...items].sort((a, b) => a.path.localeCompare(b.path));
  return (
    <section aria-label={title}>
      <div className="group flex h-7 items-center gap-1 pr-2 pl-1.5">
        <button
          type="button"
          aria-expanded={!folded}
          onClick={onFold}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs font-medium text-muted"
        >
          <CaretRightIcon
            className={`size-3.5 shrink-0 transition-transform duration-100 ${folded ? '' : 'rotate-90'}`}
          />
          <span className="truncate">{title}</span>
        </button>
        <span className="flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">{actions}</span>
        <span className="min-w-4 rounded-full bg-hover px-1.5 text-center text-[10px] font-semibold text-muted tabular-nums">
          {items.length}
        </span>
      </div>
      {!folded && <ul>{sorted.map(row)}</ul>}
    </section>
  );
}

function Row({
  change,
  onOpen,
  onMenu,
  actions,
}: {
  change: ScmChange;
  onOpen: () => void;
  onMenu: (event: ReactMouseEvent) => void;
  actions: React.ReactNode;
}) {
  const name = baseName(change.path);
  const dir = change.path.slice(0, change.path.length - name.length).replace(/\/$/, '');
  const tone = TONES[change.letter] ?? '';
  const label = LABELS[change.letter] ?? change.letter;
  return (
    <li className="group relative flex h-7 items-center hover:bg-hover/70">
      <button
        type="button"
        title={`${change.from ? `${change.from} → ` : ''}${change.path} · ${label}`}
        onClick={onOpen}
        onContextMenu={onMenu}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 pr-2 pl-5 text-left text-[13px]"
      >
        <FileIcon name={name} className="size-4" />
        <span className={`shrink-0 truncate ${tone} ${change.letter === 'D' ? 'line-through' : ''}`}>{name}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-faint">{dir}</span>
      </button>
      <span className="hidden shrink-0 items-center group-focus-within:flex group-hover:flex">{actions}</span>
      <span className={`w-5 shrink-0 pr-2 text-right text-[10px] font-semibold ${tone}`} aria-label={label}>
        {change.letter}
      </span>
    </li>
  );
}

/** The branches, filtered as you type; a name that is not one creates it from HEAD. */
function BranchPicker({
  projectId,
  onClose,
  onPick,
}: {
  projectId: string;
  onClose: () => void;
  onPick: (name: string, create: boolean) => void;
}) {
  const [branches, setBranches] = useState<ScmBranch[] | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.scmBranches(projectId).then(setBranches, (e: unknown) => setError(errorMessage(e)));
  }, [projectId]);
  const name = query.trim();
  const shown = (branches ?? []).filter((b) => b.name.toLowerCase().includes(name.toLowerCase())).slice(0, 50);
  const exists = (branches ?? []).some((b) => b.name === name);
  return (
    <>
      <div aria-hidden className="fixed inset-0 z-20" onClick={onClose} />
      <div
        data-covers-browser
        className="absolute top-full right-2 left-2 z-30 mt-0.5 animate-pop rounded-md border border-border-strong bg-panel shadow-[0_8px_24px_rgb(0_0_0/0.25)]"
      >
        <input
          autoFocus
          aria-label="Branch"
          placeholder="Switch to a branch, or name a new one"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'Enter' && name) onPick(name, !exists);
          }}
          className="h-8 w-full border-b border-border bg-transparent px-2.5 text-[13px] outline-none placeholder:text-faint"
        />
        <ul className="max-h-72 overflow-y-auto py-1">
          {name && !exists && (
            <li>
              <button
                type="button"
                onClick={() => onPick(name, true)}
                className="flex w-full items-center gap-2 px-2.5 py-1 text-left text-[13px] hover:bg-hover"
              >
                <GitBranchIcon className="size-4 shrink-0 text-accent" />
                <span className="truncate">
                  Create <span className="font-medium">{name}</span> from here
                </span>
              </button>
            </li>
          )}
          {branches === null && !error && (
            <li aria-busy="true" aria-label="Reading the branches" className="flex flex-col gap-2 px-2.5 py-1.5">
              <Skeleton className="h-3 w-3/5" />
              <Skeleton className="h-3 w-2/5" />
              <Skeleton className="h-3 w-1/2" />
            </li>
          )}
          {error && <li className="px-2.5 py-1 text-xs text-danger">{error}</li>}
          {shown.map((branch) => (
            <li key={branch.name}>
              <button
                type="button"
                disabled={branch.current}
                onClick={() => onPick(branch.name, false)}
                className="flex w-full items-center gap-2 px-2.5 py-1 text-left text-[13px] hover:bg-hover disabled:cursor-default"
              >
                {branch.current ? (
                  <CheckIcon className="size-4 shrink-0 text-accent" />
                ) : (
                  <GitBranchIcon className={`size-4 shrink-0 ${branch.remote ? 'text-faint' : 'text-muted'}`} />
                )}
                <span className={`truncate ${branch.remote ? 'text-muted' : ''}`}>{branch.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
