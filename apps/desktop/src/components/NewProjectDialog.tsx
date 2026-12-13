import { FolderOpenIcon, GitBranchIcon, PackageIcon } from '@getnothing/icons';
import { type FormEvent, useEffect, useState } from 'react';

import { api, errorMessage, type GitHubOwner } from '@/lib/api';
import { MACHINE } from '@/lib/platform';

import { GitHubMark } from './GitHubMark';
import { Choices } from './SettingsParts';
import { SkeletonList } from './Skeleton';
import { Button, Input } from './ui';

/** What a project starts as: one repository, several, or a GitHub organization's. */
export type NewProjectKind = 'repo' | 'repos' | 'org';

const KINDS = [
  {
    id: 'repo',
    label: 'A repository',
    detail: `A new folder made a git repository, or a folder already on this ${MACHINE}.`,
    icon: <GitBranchIcon className="size-4" />,
  },
  {
    id: 'repos',
    label: 'Several repositories',
    detail: 'A folder for their clones. Pick them from GitHub next, from anywhere.',
    icon: <PackageIcon className="size-4" />,
  },
  {
    id: 'org',
    label: 'A GitHub organization',
    detail: 'Its repositories in one go; the ones it makes later are suggested.',
    icon: <GitHubMark className="size-4" />,
  },
] as const;

/**
 * A new project: one repository (a name, which also names its new folder in the developer folder, made a git
 * repository; or an existing folder), several repositories (a plain folder for their clones), or a GitHub
 * organization (its account picked here). For the last two, the repositories are picked next, on the overview.
 */
export function NewProjectDialog({
  connected,
  onCreate,
  onOpenFolder,
  onOpenSettings,
  onClose,
}: {
  /** GitHub is linked: its organizations can be listed. */
  connected: boolean;
  onCreate: (name: string, kind: NewProjectKind, owner: string | null) => Promise<boolean>;
  onOpenFolder: () => Promise<void>;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<NewProjectKind>('repo');
  const [name, setName] = useState('');
  const [owner, setOwner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  // An organization names the project until a name is typed.
  const shownName = name.trim() || (kind === 'org' ? (owner ?? '') : '');
  const ready = shownName !== '' && (kind !== 'org' || owner !== null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    const ok = await onCreate(shownName, kind, kind === 'org' ? owner : null);
    setBusy(false);
    if (ok) onClose();
  }

  const slug = folderSlug(shownName) || 'my-project';

  return (
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/50 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-title"
        onSubmit={(e) => void submit(e)}
        className="flex w-full max-w-lg animate-pop flex-col gap-4 rounded-xl border border-border-strong bg-panel p-5 shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <h2 id="new-project-title" className="text-[15px] font-semibold">
          New project
        </h2>
        <Choices label="What the project holds" value={kind} options={KINDS} onChange={setKind} columns={1} />
        {kind === 'org' && (
          <OwnerList connected={connected} value={owner} onChange={setOwner} onOpenSettings={onOpenSettings} />
        )}
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">Name</span>
          <Input
            autoFocus
            placeholder={kind === 'org' ? (owner ?? 'My organization') : 'My project'}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <p className="flex items-center gap-2 text-xs text-muted">
          <GitBranchIcon className="size-3.5 shrink-0" />
          {kind === 'repo' ? (
            <span>
              Creates <code className="font-mono text-foreground">~/Development/{slug}</code> with{' '}
              <code className="font-mono">git init</code>.
            </span>
          ) : (
            <span>
              Creates <code className="font-mono text-foreground">~/Development/{slug}</code> for the clones, then lists
              the repositories to add.
            </span>
          )}
        </p>
        <div className="mt-1 flex items-center gap-2">
          {kind === 'repo' && (
            <Button
              type="button"
              variant="ghost"
              className="-ml-2"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onOpenFolder().finally(() => setBusy(false));
              }}
            >
              <FolderOpenIcon className="size-3.5" /> Open an existing folder…
            </Button>
          )}
          <Button type="button" className="ml-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!ready || busy}>
            {busy ? 'Creating…' : 'Create'}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** The user's GitHub account and their organizations, to pick the one the project follows. */
export function OwnerList({
  connected,
  value,
  onChange,
  onOpenSettings,
}: {
  connected: boolean;
  value: string | null;
  onChange: (login: string) => void;
  onOpenSettings: () => void;
}) {
  const [owners, setOwners] = useState<GitHubOwner[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    api.gitHubOwners().then(
      (list) => live && setOwners(list),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [connected]);

  if (!connected) {
    return (
      <div className="flex items-center gap-3 rounded-plate bg-plate-2 px-3.5 py-3 text-muted">
        <span className="flex-1">Link your GitHub account in Settings to list its organizations.</span>
        <Button onClick={onOpenSettings}>Open settings</Button>
      </div>
    );
  }
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-xs text-muted">Organization</legend>
      <div
        role="radiogroup"
        aria-label="Organization"
        className="flex max-h-44 flex-col overflow-y-auto rounded-plate bg-panel p-1 shadow-[inset_0_0_0_1px_var(--color-border)]"
      >
        {error && <p className="px-2.5 py-2 text-danger">{error}</p>}
        {!owners && !error && <SkeletonList rows={3} dense label="Loading your organizations" />}
        {owners?.map((o) => (
          <button
            key={o.login}
            type="button"
            role="radio"
            aria-checked={value === o.login}
            onClick={() => onChange(o.login)}
            className={`flex items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left transition-colors duration-[120ms] ${
              value === o.login ? 'bg-active' : 'hover:bg-hover'
            }`}
          >
            <img src={o.avatarUrl} alt="" className="size-5 shrink-0 squircle" />
            <span className="min-w-0 flex-1 truncate font-medium">{o.login}</span>
            <span className="text-xs text-faint">{o.kind === 'user' ? 'Your account' : 'Organization'}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** As the backend names the folder: lowercase, accents dropped, dashes between words. */
function folderSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
