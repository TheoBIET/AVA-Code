import { FolderOpenIcon, GitBranchIcon, PackageIcon, UsersIcon } from '@getnothing/icons';
import { type FormEvent, useEffect, useState } from 'react';

import { soleForge } from '@/lib/accounts';
import { api, errorMessage, type GitHubOwner } from '@/lib/api';
import type { Forge } from '@/lib/forge';
import { MACHINE } from '@/lib/platform';
import { useAccounts } from '@/lib/useAccounts';

import { GitHubMark } from './GitHubMark';
import { GitLabMark, ProviderMark } from './GitLabMark';
import { Choices } from './SettingsParts';
import { SkeletonList } from './Skeleton';
import { Button, Input } from './ui';

/** What a project starts as: one repository, several, or a GitHub organization's (or a GitLab group's). */
export type NewProjectKind = 'repo' | 'repos' | 'org';

/** An organization or account to follow: a GitHub login, or a GitLab group's full path on its host. */
export type OwnerRef = { provider: 'github' | 'gitlab'; host: string | null; login: string };

const ownerKey = (o: OwnerRef) => `${o.provider}:${o.host ?? ''}:${o.login}`;

/** The third kind's words, by the forge of the user's accounts (`any`: both, or none). */
const ORG_WORDS = {
  github: {
    label: 'An organization',
    detail: 'A GitHub organization: its repositories in one go, the ones it makes later suggested.',
  },
  gitlab: { label: 'A group', detail: 'A GitLab group: its projects in one go, the ones it makes later suggested.' },
  any: {
    label: 'An organization or group',
    detail: 'A GitHub organization or a GitLab group: its repositories in one go, the ones it makes later suggested.',
  },
} as const;

/** The three kinds; the third's words and mark follow the accounts: an organization (GitHub), a group (GitLab). */
function kinds(forge: Forge | null) {
  return [
    {
      id: 'repo',
      label: 'A repository',
      detail: `A new folder made a git repository, or a folder already on this ${MACHINE}.`,
      icon: <GitBranchIcon className="size-4" />,
    },
    {
      id: 'repos',
      label: 'Several repositories',
      detail: 'A folder for their clones. Pick them from GitHub or GitLab next, from anywhere.',
      icon: <PackageIcon className="size-4" />,
    },
    {
      id: 'org',
      label: ORG_WORDS[forge ?? 'any'].label,
      detail: ORG_WORDS[forge ?? 'any'].detail,
      icon: forge ? <ProviderMark provider={forge} className="size-4" /> : <UsersIcon className="size-4" />,
    },
  ] as const;
}

/**
 * A new project: one repository (a name, which also names its new folder in the developer folder, made a git
 * repository; or an existing folder), several repositories (a plain folder for their clones), or a GitHub
 * organization (its account picked here). For the last two, the repositories are picked next, on the overview.
 */
export function NewProjectDialog({
  onCreate,
  onOpenFolder,
  onOpenSettings,
  onClose,
}: {
  onCreate: (name: string, kind: NewProjectKind, owner: OwnerRef | null) => Promise<boolean>;
  onOpenFolder: () => Promise<void>;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<NewProjectKind>('repo');
  const forge = soleForge(useAccounts().accounts);
  const [name, setName] = useState('');
  const [owner, setOwner] = useState<OwnerRef | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  // An organization names the project until a name is typed.
  // A GitLab group goes by its last part: `platform` of `halden/platform`.
  const ownerName = owner?.login.split('/').pop() ?? '';
  const shownName = name.trim() || (kind === 'org' ? ownerName : '');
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
        <Choices label="What the project holds" value={kind} options={kinds(forge)} onChange={setKind} columns={1} />
        {kind === 'org' && <OwnerList value={owner} onChange={setOwner} onOpenSettings={onOpenSettings} />}
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">Name</span>
          <Input
            autoFocus
            placeholder={
              kind === 'org' ? ownerName || (forge === 'gitlab' ? 'My group' : 'My organization') : 'My project'
            }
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

/**
 * The user's GitHub account and organizations, and their GitLab namespace and groups on each linked host, to pick the
 * one the project follows: the primary account's first.
 */
export function OwnerList({
  value,
  onChange,
  onOpenSettings,
}: {
  value: OwnerRef | null;
  onChange: (owner: OwnerRef) => void;
  onOpenSettings: () => void;
}) {
  const { accounts, primary, loading: accountsLoading } = useAccounts();
  const connected = accounts.some((a) => a.forge === 'github');
  const [owners, setOwners] = useState<GitHubOwner[] | null>(null);
  const [groups, setGroups] = useState<{ host: string; list: GitHubOwner[] }[]>([]);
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
  const hosts = accounts.flatMap((a) => (a.forge === 'gitlab' ? [a.host] : [])).join(',');
  useEffect(() => {
    if (!hosts) return;
    let live = true;
    void Promise.all(
      hosts.split(',').map((host) =>
        api.gitLabGroups(host).then(
          (list) => ({ host, list }),
          (e: unknown) => {
            if (live) setError(errorMessage(e));
            return { host, list: [] };
          },
        ),
      ),
    ).then((found) => live && setGroups(found));
    return () => {
      live = false;
    };
  }, [hosts]);

  if (!connected && !hosts && !accountsLoading) {
    return (
      <div className="flex items-center gap-3 rounded-plate bg-plate-2 px-3.5 py-3 text-muted">
        <span className="flex-1">
          Link your GitHub or GitLab account in Settings to list its organizations or groups.
        </span>
        <Button onClick={onOpenSettings}>Open settings</Button>
      </div>
    );
  }
  const several = Boolean(connected && hosts) || groups.length > 1;
  const fromPrimary = (ref: OwnerRef) =>
    primary?.forge === ref.provider && (ref.provider === 'github' || primary.host === ref.host);
  const choices: { ref: OwnerRef; owner: GitHubOwner }[] = [
    ...(owners ?? []).map((owner) => ({ ref: { provider: 'github' as const, host: null, login: owner.login }, owner })),
    ...groups.flatMap(({ host, list }) =>
      list.map((owner) => ({ ref: { provider: 'gitlab' as const, host, login: owner.login }, owner })),
    ),
  ].sort((a, b) => Number(fromPrimary(b.ref)) - Number(fromPrimary(a.ref)));
  const loading = accountsLoading || (connected && !owners) || (hosts !== '' && groups.length === 0);
  const picked = value ? ownerKey(value) : null;
  const sole = soleForge(accounts) ?? 'any';
  const legend = { github: 'Organization', gitlab: 'Group', any: 'Organization or group' }[sole];
  const plural = { github: 'organizations', gitlab: 'groups', any: 'organizations and groups' }[sole];
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-xs text-muted">{legend}</legend>
      <div
        role="radiogroup"
        aria-label={legend}
        className="flex max-h-44 flex-col overflow-y-auto rounded-plate bg-panel p-1 shadow-[inset_0_0_0_1px_var(--color-border)]"
      >
        {error && <p className="px-2.5 py-2 text-danger">{error}</p>}
        {choices.map(({ ref, owner }) => (
          <button
            key={ownerKey(ref)}
            type="button"
            role="radio"
            aria-checked={picked === ownerKey(ref)}
            onClick={() => onChange(ref)}
            className={`flex items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left transition-colors duration-[120ms] ${
              picked === ownerKey(ref) ? 'bg-active' : 'hover:bg-hover'
            }`}
          >
            {owner.avatarUrl ? (
              <img src={owner.avatarUrl} alt="" className="size-5 shrink-0 squircle" />
            ) : (
              <span className="size-5 shrink-0 bg-active squircle" />
            )}
            <span className="min-w-0 flex-1 truncate font-medium">{owner.login}</span>
            {several &&
              (ref.provider === 'gitlab' ? (
                <span className="flex items-center gap-1 text-xs text-faint">
                  <GitLabMark className="size-3" />
                  {ref.host}
                </span>
              ) : (
                <GitHubMark className="size-3 text-faint" />
              ))}
            <span className="text-xs text-faint">{ownerKind(owner.kind)}</span>
          </button>
        ))}
        {loading && <SkeletonList rows={3} dense label={`Loading your ${plural}`} />}
      </div>
    </fieldset>
  );
}

function ownerKind(kind: GitHubOwner['kind']): string {
  if (kind === 'user') return 'Your account';
  return kind === 'group' ? 'Group' : 'Organization';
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
