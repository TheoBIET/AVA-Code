import {
  ArrowClockwiseIcon,
  CaretRightIcon,
  CopyIcon,
  FileCodeIcon,
  FileMagnifyingGlassIcon,
  HammerIcon,
  HardDriveIcon,
  LayoutIcon,
  PackageIcon,
  PauseIcon,
  PlayIcon,
  SquareIcon,
  StackIcon,
  TerminalWindowIcon,
  TrashIcon,
  TreeStructureIcon,
} from '@getnothing/icons';
import { type MouseEvent, type ReactNode, useState } from 'react';

import { DockerIcon } from '@/lib/brandIcons';
import { useDockerStats } from '@/lib/dockerStats';
import type { IconComponent } from '@/lib/icons';
import type { DockerContainer, DockerOverview } from '@/lib/native';

import { ContainerCard, useDockerActions, useDockerOverview } from './DockerMonitor';
import { SkeletonList } from './Skeleton';
import { IconButton } from './ui';

/**
 * Docker, as VS Code's Docker extension shows it, scoped to the project: its Dockerfiles and Compose files, its
 * containers as monitoring cards (CPU, memory, network), then its images, volumes and networks. "All" shows everything
 * on this Mac, as a tree. Right-click for the actions: logs and a shell open in a terminal tab, a port in a browser tab.
 */
export function DockerPanel({
  projectId,
  onTerminal,
  onBrowser,
  onOpenFile,
  onDashboard,
}: {
  projectId: string;
  onTerminal: (command: string[], title: string) => void;
  onBrowser: (url: string) => void;
  onOpenFile: (path: string) => void;
  onDashboard: () => void;
}) {
  const opener = { onTerminal, onBrowser };
  const overview = useDockerOverview(projectId);
  const { data, load } = overview;
  const actions = useDockerActions(overview, opener);
  const { busy, act, containerMenu, composeMenu, openMenu } = actions;
  const stats = useDockerStats();
  const [scope, setScope] = useState<'project' | 'all'>(() =>
    localStorage.getItem('ava.docker.scope') === 'all' ? 'all' : 'project',
  );
  const [open, setOpen] = useState<Set<string>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('ava.docker.open') ?? 'null');
      if (Array.isArray(saved)) return new Set(saved.filter((v): v is string => typeof v === 'string'));
    } catch {
      // The default below.
    }
    return new Set(['files', 'containers', 'images']);
  });

  function toggle(key: string) {
    setOpen((set) => {
      const next = new Set(set);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      localStorage.setItem('ava.docker.open', JSON.stringify([...next]));
      return next;
    });
  }

  function chooseScope(next: 'project' | 'all') {
    setScope(next);
    localStorage.setItem('ava.docker.scope', next);
  }

  if (!data) return <SkeletonList dense rows={4} label="Reading Docker" />;
  if (data.error) {
    return (
      <div className="flex flex-col gap-2 px-3 py-2 text-xs">
        <p className="text-muted">{data.error}</p>
        {data.error.includes('not running') && (
          <p className="text-faint">Start Docker Desktop (or colima), then reload.</p>
        )}
        <IconButton label="Reload" size="sm" onClick={() => void load()} className="self-start">
          <ArrowClockwiseIcon />
        </IconButton>
      </div>
    );
  }

  const mine = scope === 'project';
  const containers = data.containers.filter((c) => !mine || c.inProject);
  const images = data.images.filter((i) => !mine || i.inProject);
  const volumes = data.volumes.filter((v) => !mine || v.inProject);
  const networks = data.networks.filter((n) => !mine || n.inProject);
  const files = data.scope?.files ?? [];

  // Containers: Compose projects first, then the others.
  const groups = new Map<string, DockerContainer[]>();
  const loose: DockerContainer[] = [];
  for (const c of containers) {
    if (c.composeProject) groups.set(c.composeProject, [...(groups.get(c.composeProject) ?? []), c]);
    else loose.push(c);
  }
  const repositories = new Map<string, DockerOverview['images']>();
  for (const image of images)
    repositories.set(image.repository, [...(repositories.get(image.repository) ?? []), image]);
  const byState = [...containers].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'));

  const containerRow = (c: DockerContainer, depth: number) => (
    <Row
      key={c.id}
      depth={depth}
      icon={<StateIcon state={c.state} />}
      label={c.composeService ?? c.name}
      detail={c.composeService ? undefined : c.image}
      title={`${c.name}\n${c.image}\n${c.status}`}
      busy={busy === `container:${c.id}`}
      faded={c.state !== 'running'}
      onMenu={(e) => containerMenu(e, c)}
      onOpen={() => actions.logs(c)}
      trailing={c.ports[0] ? <span className="text-[11px] text-faint tabular-nums">:{c.ports[0].host}</span> : null}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-2 text-[13px] select-none">
      <div className="flex shrink-0 items-center gap-1 px-2 pt-1 pb-2">
        <div className="flex rounded-md bg-hover/60 p-0.5" role="radiogroup" aria-label="Show">
          {(['project', 'all'] as const).map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={scope === s}
              onClick={() => chooseScope(s)}
              className={`rounded px-2 py-0.5 text-xs transition-colors duration-100 ${scope === s ? 'bg-panel font-medium text-foreground shadow-sm' : 'text-muted hover:text-foreground'}`}
            >
              {s === 'project' ? 'This project' : 'All'}
            </button>
          ))}
        </div>
        <div className="ml-auto flex">
          <IconButton label="Open the dashboard" size="sm" onClick={onDashboard}>
            <LayoutIcon />
          </IconButton>
          <IconButton label="Reload" size="sm" onClick={() => void load()}>
            <ArrowClockwiseIcon />
          </IconButton>
        </div>
      </div>

      {mine && (
        <>
          <Header
            icon={FileCodeIcon}
            title="Docker files"
            count={files.length}
            open={open.has('files')}
            onToggle={() => toggle('files')}
          />
          {open.has('files') &&
            files.map((f) => {
              const absolute = `${data.scope?.root ?? ''}/${f.path}`;
              return (
                <Row
                  key={f.path}
                  depth={1}
                  icon={
                    f.kind === 'compose' ? (
                      <PackageIcon className="size-4 text-muted" />
                    ) : (
                      <FileCodeIcon className="size-4 text-muted" />
                    )
                  }
                  label={f.path.split('/').pop() ?? f.path}
                  detail={f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : undefined}
                  busy={busy === `composefile:${absolute}`}
                  onOpen={() => onOpenFile(f.path)}
                  onMenu={(e) =>
                    openMenu(e, [
                      { label: 'Open', icon: FileCodeIcon, onSelect: () => onOpenFile(f.path) },
                      ...(f.kind === 'compose'
                        ? ([
                            'separator',
                            {
                              label: 'Compose up',
                              icon: PlayIcon,
                              onSelect: () => void act('composefile', absolute, 'up'),
                            },
                            {
                              label: 'Compose up, in a terminal',
                              icon: TerminalWindowIcon,
                              onSelect: () =>
                                onTerminal(['docker', 'compose', '--file', absolute, 'up'], `up ${f.path}`),
                            },
                            {
                              label: 'Compose down',
                              icon: SquareIcon,
                              onSelect: () => void act('composefile', absolute, 'down'),
                            },
                          ] as const)
                        : ([
                            'separator',
                            {
                              label: 'Build',
                              icon: HammerIcon,
                              onSelect: () => {
                                const folder = absolute.slice(0, absolute.lastIndexOf('/'));
                                const tag = (folder.split('/').pop() ?? 'image')
                                  .toLowerCase()
                                  .replace(/[^a-z0-9_.-]/g, '');
                                onTerminal(
                                  ['docker', 'build', '--file', absolute, '--tag', tag, folder],
                                  `build ${tag}`,
                                );
                              },
                            },
                          ] as const)),
                    ])
                  }
                />
              );
            })}
          {open.has('files') && files.length === 0 && <Empty>No Dockerfile or Compose file in the project.</Empty>}
        </>
      )}

      <Header
        icon={DockerIcon}
        title="Containers"
        count={containers.length}
        open={open.has('containers')}
        onToggle={() => toggle('containers')}
      />
      {open.has('containers') && mine && (
        <div className="flex flex-col gap-2 px-2 pt-1 pb-2">
          {byState.map((c) => (
            <ContainerCard
              key={c.id}
              compact
              container={c}
              samples={stats.get(c.id) ?? []}
              actions={actions}
              opener={opener}
            />
          ))}
          {containers.length === 0 && (
            <p className="rounded-md border border-dashed border-border px-3 py-3 text-xs text-muted">
              No container of this project runs.{' '}
              {files.some((f) => f.kind === 'compose') ? 'Right-click a Compose file to start it.' : ''}
            </p>
          )}
        </div>
      )}
      {open.has('containers') && !mine && (
        <>
          {[...groups].map(([project, list]) => {
            const key = `compose:${project}`;
            const running = list.filter((c) => c.state === 'running').length;
            return (
              <div key={key}>
                <Row
                  depth={1}
                  icon={<PackageIcon className="size-4 text-muted" />}
                  label={project}
                  detail={`${running}/${list.length} running`}
                  chevron={open.has(key) ? 'open' : 'closed'}
                  busy={busy === `compose:${project}`}
                  onOpen={() => toggle(key)}
                  onMenu={(e) => composeMenu(e, project)}
                />
                {open.has(key) && list.map((c) => containerRow(c, 2))}
              </div>
            );
          })}
          {loose.map((c) => containerRow(c, 1))}
          {containers.length === 0 && <Empty>No container.</Empty>}
        </>
      )}

      <Header
        icon={StackIcon}
        title="Images"
        count={images.length}
        open={open.has('images')}
        onToggle={() => toggle('images')}
      />
      {open.has('images') &&
        [...repositories].map(([repository, tags]) => {
          const key = `repo:${repository}`;
          return (
            <div key={key}>
              <Row
                depth={1}
                icon={<StackIcon className="size-4 text-muted" />}
                label={repository}
                detail={tags.length > 1 ? `${tags.length} tags` : undefined}
                chevron={open.has(key) ? 'open' : 'closed'}
                onOpen={() => toggle(key)}
              />
              {open.has(key) &&
                tags.map((image) => {
                  const name = `${image.repository}:${image.tag}`;
                  return (
                    <Row
                      key={image.id + image.tag}
                      depth={2}
                      icon={
                        <span className={`size-2 rounded-full ${image.inUse ? 'bg-success' : 'bg-border-strong'}`} />
                      }
                      label={image.tag}
                      detail={`${image.size} · ${image.created}`}
                      busy={busy === `image:${name}`}
                      onMenu={(e) =>
                        openMenu(e, [
                          {
                            label: 'Inspect',
                            icon: FileMagnifyingGlassIcon,
                            onSelect: () => onTerminal(['docker', 'image', 'inspect', name], `inspect ${name}`),
                          },
                          { label: 'Pull', icon: ArrowClockwiseIcon, onSelect: () => void act('image', name, 'pull') },
                          {
                            label: 'Copy name',
                            icon: CopyIcon,
                            onSelect: () => void navigator.clipboard.writeText(name),
                          },
                          'separator',
                          {
                            label: 'Remove',
                            icon: TrashIcon,
                            danger: true,
                            disabled: image.inUse,
                            onSelect: () => void act('image', name, 'remove', `Remove ${name}?`),
                          },
                        ])
                      }
                    />
                  );
                })}
            </div>
          );
        })}

      <Header
        icon={HardDriveIcon}
        title="Volumes"
        count={volumes.length}
        open={open.has('volumes')}
        onToggle={() => toggle('volumes')}
      />
      {open.has('volumes') &&
        volumes.map((v) => (
          <Row
            key={v.name}
            depth={1}
            icon={<HardDriveIcon className="size-4 text-muted" />}
            label={v.name}
            detail={v.composeProject ?? v.driver}
            busy={busy === `volume:${v.name}`}
            onMenu={(e) =>
              openMenu(e, [
                {
                  label: 'Inspect',
                  icon: FileMagnifyingGlassIcon,
                  onSelect: () => onTerminal(['docker', 'volume', 'inspect', v.name], `inspect ${v.name}`),
                },
                'separator',
                {
                  label: 'Remove',
                  icon: TrashIcon,
                  danger: true,
                  onSelect: () => void act('volume', v.name, 'remove', `Remove the volume ${v.name} and its data?`),
                },
              ])
            }
          />
        ))}

      <Header
        icon={TreeStructureIcon}
        title="Networks"
        count={networks.length}
        open={open.has('networks')}
        onToggle={() => toggle('networks')}
      />
      {open.has('networks') &&
        networks.map((n) => (
          <Row
            key={n.id}
            depth={1}
            icon={<TreeStructureIcon className="size-4 text-muted" />}
            label={n.name}
            detail={n.driver}
            faded={n.builtin}
            busy={busy === `network:${n.name}`}
            onMenu={(e) =>
              openMenu(e, [
                {
                  label: 'Inspect',
                  icon: FileMagnifyingGlassIcon,
                  onSelect: () => onTerminal(['docker', 'network', 'inspect', n.name], `inspect ${n.name}`),
                },
                'separator',
                {
                  label: 'Remove',
                  icon: TrashIcon,
                  danger: true,
                  disabled: n.builtin,
                  onSelect: () => void act('network', n.name, 'remove', `Remove the network ${n.name}?`),
                },
              ])
            }
          />
        ))}
    </div>
  );
}

function Header({
  icon: Icon,
  title,
  count,
  open,
  onToggle,
  actions,
}: {
  icon: IconComponent;
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  actions?: ReactNode;
}) {
  return (
    <div className="group flex h-7 shrink-0 items-center pr-1.5 pl-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-center gap-1 text-xs font-medium text-muted hover:text-foreground"
      >
        <CaretRightIcon className={`size-3.5 shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
        <Icon className="size-3.5 shrink-0" />
        <span className="truncate">{title}</span>
        <span className="font-normal text-faint tabular-nums">{count}</span>
      </button>
      <span className="opacity-0 transition-opacity group-hover:opacity-100">{actions}</span>
    </div>
  );
}

function Row({
  depth,
  icon,
  label,
  detail,
  title,
  chevron,
  busy = false,
  faded = false,
  trailing,
  onOpen,
  onMenu,
}: {
  depth: number;
  icon: ReactNode;
  label: string;
  detail?: string;
  title?: string;
  chevron?: 'open' | 'closed';
  busy?: boolean;
  faded?: boolean;
  trailing?: ReactNode;
  onOpen?: () => void;
  onMenu?: (event: MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onOpen}
      onContextMenu={(e) => {
        if (!onMenu) return;
        e.preventDefault();
        onMenu(e);
      }}
      style={{ paddingLeft: depth * 12 + 6 }}
      className={`flex h-6 w-full items-center gap-1.5 pr-2 text-left hover:bg-hover ${faded ? 'text-muted' : 'text-foreground'} ${busy ? 'animate-pulse' : ''}`}
    >
      {chevron ? (
        <CaretRightIcon
          className={`size-3.5 shrink-0 text-muted transition-transform duration-150 ${chevron === 'open' ? 'rotate-90' : ''}`}
        />
      ) : (
        <span className="w-3.5 shrink-0" />
      )}
      <span className="grid size-4 shrink-0 place-items-center">{icon}</span>
      <span className="truncate">{label}</span>
      {detail && <span className="min-w-0 truncate text-xs text-faint">{detail}</span>}
      {trailing && <span className="ml-auto shrink-0">{trailing}</span>}
    </button>
  );
}

function StateIcon({ state }: { state: string }) {
  if (state === 'running') return <PlayIcon variant="fill" className="size-3.5 text-success" />;
  if (state === 'paused') return <PauseIcon className="size-3.5 text-warning" />;
  if (state === 'restarting') return <ArrowClockwiseIcon className="size-3.5 animate-spin text-warning" />;
  return <SquareIcon variant="fill" className="size-3 text-danger/70" />;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="py-1 pl-9 text-xs text-faint">{children}</p>;
}
