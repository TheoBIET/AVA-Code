import { openUrl } from '@tauri-apps/plugin-opener';
import { GitBranch, Pencil, RotateCw, Trash2 } from 'lucide-react';
import { useState } from 'react';

import type { Repo, Service, ServiceIcon } from '@/lib/api';
import { techIcon, logoColor } from '@/lib/techIcons';

import { GitHubMark } from './GitHubMark';
import { useOverlay } from './Overlay';
import { ServiceForm } from './ServiceForm';
import { ServiceIconButton } from './ServiceIcon';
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
        onSubmit={async (name, repoUrl) => {
          const ok = await onUpdate(name, repoUrl);
          if (ok) setEditing(false);
          return ok;
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  const { repo, manifest } = service;
  const canRead = repo?.provider === 'github';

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
          { label: 'Remove…', danger: true, onSelect: () => void remove() },
        ])
      }
      className={`group flex min-h-11 items-center gap-3 py-2 pr-3 pl-2 transition-colors duration-100 hover:bg-hover/60`}
    >
      <ServiceIconButton service={service} onChange={onIcon} />
      <div className={`flex w-44 min-w-0 shrink-0 flex-col`}>
        <span className="flex items-baseline gap-1.5">
          <span className="truncate font-medium">{service.name}</span>
          {manifest?.version && (
            <span className="shrink-0 font-mono text-[11px] text-faint tabular-nums">v{manifest.version}</span>
          )}
        </span>
        {manifest?.description && (
          <span className="truncate text-xs text-muted" title={manifest.description}>
            {manifest.description}
          </span>
        )}
      </div>

      <Location service={service} />

      <div className="ml-auto flex shrink-0 items-center gap-1">
        {inspecting ? (
          <span className="flex items-center gap-1.5 text-xs text-muted">
            <RotateCw className="size-3 animate-spin" /> Reading repository…
          </span>
        ) : (
          manifest?.stack.map((label) => {
            const logo = techIcon(label);
            return (
              <span
                key={label}
                className="flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted"
              >
                {logo && (
                  <svg viewBox="0 0 24 24" className="size-3" fill={logoColor(logo.hex)} aria-hidden>
                    <path d={logo.path} />
                  </svg>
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
  if (!repo) return <span className="text-muted">No repository</span>;
  return (
    <button
      type="button"
      title={`Open ${path ? folderUrl(repo, path) : repo.url}`}
      onClick={() => void openUrl(path ? folderUrl(repo, path) : repo.url)}
      className="flex min-w-0 items-center gap-1.5 rounded px-1 font-mono text-xs text-muted hover:text-foreground hover:underline hover:underline-offset-2"
    >
      {repo.provider === 'github' ? (
        <GitHubMark className="size-3.5 shrink-0 text-faint" />
      ) : (
        <GitBranch className="size-3.5 shrink-0 text-faint" />
      )}
      <span className="truncate">
        {repo.path}
        {path && <span className="text-faint">/{path}</span>}
      </span>
      {!path && <span className="shrink-0 text-faint">{repo.host}</span>}
    </button>
  );
}

/** The folder's page on GitHub or GitLab, on the default branch. */
function folderUrl(repo: Repo, path: string): string {
  return `${repo.url}/${repo.provider === 'gitlab' ? '-/' : ''}tree/HEAD/${path}`;
}
