import { openUrl } from '@tauri-apps/plugin-opener';
import { Boxes, GitBranch, Package, Pencil, RotateCw, Trash2 } from 'lucide-react';
import { useState } from 'react';

import type { Repo, Service, ServiceIcon } from '@/lib/api';
import { techIcon, logoColor } from '@/lib/techIcons';

import { GitHubMark } from './GitHubMark';
import { useOverlay } from './Overlay';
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
};

/** A service: its name and version, what its manifest says, and its repository (with its folder, for a package). */
export function ServiceRow({ service, inspecting, onUpdate, onRemove, onInspect, onIcon }: Props) {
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
  // GitHub through its API; GitLab from the project's folder, or its API for a public repository.
  const canRead = Boolean(repo);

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
      className="group flex items-center gap-3 py-2.5 pr-3 pl-2.5 transition-colors duration-100 hover:bg-hover/60"
    >
      <ServiceIconButton service={service} onChange={onIcon} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-medium">{service.name}</span>
          {manifest?.version && (
            <span className="shrink-0 font-mono text-[11px] text-faint tabular-nums">v{manifest.version}</span>
          )}
          {service.parentId && (
            <span
              title="Found in the repository's monorepo"
              className="flex shrink-0 items-center gap-1 self-center rounded-full border border-border px-1.5 text-[10px] leading-4 text-faint"
            >
              <Boxes className="size-2.5" />
              monorepo
            </span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          {manifest?.description && (
            <span className="min-w-0 truncate" title={manifest.description}>
              {manifest.description}
            </span>
          )}
          {manifest?.description && <span className="shrink-0 text-faint">·</span>}
          <Location service={service} />
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {inspecting ? (
          <span aria-busy="true" aria-label="Reading repository" className="flex items-center gap-1">
            <Skeleton className="h-5 w-14 rounded-md" />
            <Skeleton className="h-5 w-10 rounded-md" />
          </span>
        ) : (
          manifest?.stack.map((label) => {
            const logo = techIcon(label);
            return (
              <span
                key={label}
                className="flex h-6 items-center gap-1.5 rounded-md bg-hover/70 px-2 text-[11px] text-muted"
              >
                {logo ? (
                  <svg viewBox="0 0 24 24" className="size-3" fill={logoColor(logo.hex)} aria-hidden>
                    <path d={logo.path} />
                  </svg>
                ) : (
                  <Package className="size-3 text-faint" aria-hidden />
                )}
                {label}
              </span>
            );
          })
        )}
        <div className="ml-1 flex opacity-0 transition-opacity duration-100 group-focus-within:opacity-100 group-hover:opacity-100">
          {canRead && (
            <IconButton label="Read the repository again" disabled={inspecting} onClick={onInspect}>
              <RotateCw className="size-3.5" />
            </IconButton>
          )}
          <IconButton label="Edit service" onClick={() => setEditing(true)}>
            <Pencil className="size-3.5" />
          </IconButton>
          <IconButton label="Remove service" variant="danger" onClick={() => void remove()}>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

/** The service's repository, and its folder there for a package of a monorepo. */
function Location({ service }: { service: Service }) {
  const { repo, path } = service;
  if (!repo) return <span className="shrink-0 text-faint">No repository</span>;
  const url = path ? folderUrl(repo, path) : repo.url;
  return (
    <button
      type="button"
      title={`Open ${url}`}
      onClick={() => void openUrl(url)}
      className="flex min-w-0 shrink-0 items-center gap-1 font-mono text-[11px] text-faint hover:text-foreground hover:underline hover:underline-offset-2"
    >
      {repo.provider === 'github' ? (
        <GitHubMark className="size-3 shrink-0" />
      ) : (
        <GitBranch className="size-3 shrink-0" />
      )}
      <span className="truncate">{path ?? repo.path}</span>
    </button>
  );
}

/** The folder's page on GitHub or GitLab, on the default branch. */
function folderUrl(repo: Repo, path: string): string {
  return `${repo.url}/${repo.provider === 'gitlab' ? '-/' : ''}tree/HEAD/${path}`;
}
