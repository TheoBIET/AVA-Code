import { ArrowClockwiseIcon, GitBranchIcon, PackageIcon, PencilSimpleIcon, TrashIcon } from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useState } from 'react';

import type { Project, PropertyValues, Repo, Service, ServiceIcon } from '@/lib/api';
import { propertiesOf } from '@/lib/properties';

import { ProviderMark } from './GitLabMark';
import { useOverlay } from './Overlay';
import { ServicePropertyChips } from './PropertyFields';
import { CloneButton } from './RepoTools';
import { ServiceForm } from './ServiceForm';
import { ServiceIconButton } from './ServiceIcon';
import { Skeleton } from './Skeleton';
import { IconButton } from './ui';

type Props = {
  service: Service;
  /** Its repository is being read. */
  inspecting: boolean;
  onUpdate: (name: string, repoUrl: string) => Promise<boolean>;
  onRemove: () => void;
  onInspect: () => void;
  onIcon: (icon: ServiceIcon | null) => void;
  /** Its repository is not on this Mac yet, in a project whose folder holds the clones: it can be cloned there. */
  clone?: { busy: boolean; onClone: () => void };
  /** The project's properties: the service's values show under it, each opens its options. */
  properties?: { project: Pick<Project, 'properties'>; onChange: (values: PropertyValues) => void };
};

/** A service: its name and version, what its manifest says, and its repository (with its folder, for a package). */
export function ServiceRow({ service, inspecting, onUpdate, onRemove, onInspect, onIcon, clone, properties }: Props) {
  const [editing, setEditing] = useState(false);
  const { openMenu, confirm } = useOverlay();

  if (editing) {
    return (
      <ServiceForm
        initialName={service.name}
        initialRepoUrl={service.repo?.url ?? ''}
        submitLabel="Save"
        onSubmit={(name, repoUrl) => {
          // Optimistic: the new name shows at once; a refused change comes back in a toast.
          setEditing(false);
          return onUpdate(name, repoUrl);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  const { repo, manifest } = service;
  // GitHub through its API; GitLab from the service's clone, else its API (with the GitLab account's token).
  const canRead = Boolean(repo);
  // What it is made with, as its manifest says, or what it does.
  let what: string[] = manifest?.stack ?? [];
  if (what.length === 0 && manifest?.description) what = [manifest.description];
  const packages = service.workspace?.packages.length ?? 0;

  async function remove() {
    const ok = await confirm({
      title: `Remove ${service.name}?`,
      body: 'Its tasks stay on the board, unlinked from it.',
      confirmLabel: 'Remove service',
      danger: true,
    });
    if (ok) onRemove();
  }

  return (
    <div
      onContextMenu={(e) =>
        openMenu(e, [
          ...(repo
            ? ([
                { label: 'Open repository', hint: repo.path, onSelect: () => void openUrl(repo.url) },
                { label: 'Copy repository link', onSelect: () => void navigator.clipboard.writeText(repo.url) },
              ] as const)
            : []),
          ...(canRead ? ([{ label: 'Read the repository again', onSelect: onInspect }] as const) : []),
          ...(repo ? (['separator'] as const) : []),
          { label: 'Edit', onSelect: () => setEditing(true) },
          { label: 'Copy name', onSelect: () => void navigator.clipboard.writeText(service.name) },
          'separator',
          { label: 'Remove…', danger: true, onSelect: () => void remove() },
        ])
      }
      className="group flex min-h-11 items-center gap-3 py-2 pr-3 pl-2.5 transition-colors duration-[120ms] hover:bg-hover"
    >
      <ServiceIconButton service={service} onChange={onIcon} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate font-medium">{service.name}</span>
          {manifest?.version && (
            <span className="num shrink-0 font-mono text-[11.5px] text-faint">v{manifest.version}</span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          {inspecting ? (
            <span aria-busy="true" aria-label="Reading repository" className="flex items-center gap-1">
              <Skeleton className="h-3 w-24 rounded-chip" />
            </span>
          ) : (
            what.length > 0 && (
              <span className="min-w-0 truncate" title={manifest?.description ?? undefined}>
                {what.join(' · ')}
              </span>
            )
          )}
          {what.length > 0 && !inspecting && <span className="shrink-0 text-faint">·</span>}
          <Location service={service} />
        </span>
        {properties && propertiesOf(properties.project).length > 0 && (
          <span className="mt-1 flex min-w-0">
            <ServicePropertyChips project={properties.project} service={service} onChange={properties.onChange} />
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {clone && <CloneButton busy={clone.busy} onClone={clone.onClone} />}
        {service.parentId && (
          <span
            title="Found in the repository's monorepo"
            className="flex h-[22px] items-center gap-1 rounded-chip bg-hover px-[7px] text-xs text-muted"
          >
            <PackageIcon className="size-3" />
            Package
          </span>
        )}
        {packages > 0 && (
          <span
            title={service.workspace?.tool ?? undefined}
            className="flex h-[22px] items-center rounded-chip px-[7px] text-xs text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)]"
          >
            {packages} {packages === 1 ? 'package' : 'packages'}
          </span>
        )}
        <div className="flex opacity-0 transition-opacity duration-[120ms] group-focus-within:opacity-100 group-hover:opacity-100">
          {canRead && (
            <IconButton label="Read the repository again" disabled={inspecting} onClick={onInspect}>
              <ArrowClockwiseIcon className="size-3.5" />
            </IconButton>
          )}
          <IconButton label="Edit service" onClick={() => setEditing(true)}>
            <PencilSimpleIcon className="size-3.5" />
          </IconButton>
          <IconButton label="Remove service" variant="danger" onClick={() => void remove()}>
            <TrashIcon className="size-3.5" />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

/**
 * The service's repository, and its folder there for a package of a monorepo; for a clone on no host AVA reads, its
 * place in the project's folder.
 */
function Location({ service }: { service: Service }) {
  const { repo, path } = service;
  if (!repo && (service.place || service.folder)) {
    return (
      <span
        title={service.remote ?? 'No remote'}
        className="flex min-w-0 shrink items-center gap-1 font-mono text-[11.5px] text-muted"
      >
        <GitBranchIcon className="size-3 shrink-0" />
        <span className="truncate">{service.place ?? service.folder}</span>
      </span>
    );
  }
  if (!repo) return <span className="shrink-0 text-faint">No repository</span>;
  const url = path ? folderUrl(repo, path) : repo.url;
  return (
    <button
      type="button"
      title={`Open ${url}`}
      onClick={() => void openUrl(url)}
      className="flex min-w-0 shrink items-center gap-1 font-mono text-[11.5px] text-muted hover:text-foreground hover:underline hover:underline-offset-2"
    >
      <ProviderMark provider={repo.provider} className="size-3 shrink-0" />
      <span className="truncate">{path ?? repo.path}</span>
    </button>
  );
}

/** The folder's page on GitHub or GitLab, on the default branch. */
function folderUrl(repo: Repo, path: string): string {
  return `${repo.url}/${repo.provider === 'gitlab' ? '-/' : ''}tree/HEAD/${path}`;
}
