import {
  Boxes,
  ChevronRight,
  Container,
  Copy,
  FileSearch,
  Globe,
  HardDrive,
  Layers,
  type LucideIcon,
  Network,
  Pause,
  Play,
  RotateCw,
  ScrollText,
  Square,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useState } from 'react';

import { type DockerContainer, type DockerKind, type DockerOverview, dockerAction, dockerOverview } from '@/lib/native';

import { type MenuItem, useOverlay } from './Overlay';
import { IconButton } from './ui';

/**
 * Docker, as VS Code's Docker extension shows it: containers (grouped by Compose project), images (by repository),
 * volumes and networks, read every few seconds while shown. Right-click for the actions: logs and a shell open in a
 * terminal tab, a published port in a browser tab.
 */
export function DockerPanel({
  onTerminal,
  onBrowser,
}: {
  onTerminal: (command: string[], title: string) => void;
  onBrowser: (url: string) => void;
}) {
  const [data, setData] = useState<DockerOverview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('ava.docker.open') ?? 'null');
      if (Array.isArray(saved)) return new Set(saved.filter((v): v is string => typeof v === 'string'));
    } catch {
      // The default below.
    }
    return new Set(['containers', 'images']);
  });
  const { openMenu, confirm } = useOverlay();

  const load = useCallback(async () => setData(await dockerOverview()), []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => document.hasFocus() && void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  function toggle(key: string) {
    setOpen((set) => {
      const next = new Set(set);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      localStorage.setItem('ava.docker.open', JSON.stringify([...next]));
      return next;
    });
  }

  async function act(kind: DockerKind, target: string, action: string, ask?: string) {
    if (ask) {
      const ok = await confirm({ title: ask, body: 'This cannot be undone.', confirmLabel: 'Remove', danger: true });
      if (!ok) return;
    }
    setBusy(`${kind}:${target}`);
    setError(null);
    try {
      await dockerAction(kind, target, action);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
      void load();
    }
  }

  function containerMenu(event: MouseEvent, c: DockerContainer) {
    const running = c.state === 'running';
    const paused = c.state === 'paused';
    const items: MenuItem[] = [
      {
        label: 'View logs',
        icon: ScrollText,
        onSelect: () => onTerminal(['docker', 'logs', '--follow', '--tail', '500', c.name], `logs ${c.name}`),
      },
      {
        label: 'Attach shell',
        icon: SquareTerminal,
        disabled: !running,
        onSelect: () =>
          onTerminal(
            ['docker', 'exec', '-it', c.name, 'sh', '-c', 'command -v bash >/dev/null && exec bash || exec sh'],
            c.name,
          ),
      },
      {
        label: 'Inspect',
        icon: FileSearch,
        onSelect: () => onTerminal(['docker', 'inspect', c.name], `inspect ${c.name}`),
      },
      ...c.ports.map((p) => ({
        label: `Open localhost:${p.host}`,
        icon: Globe,
        onSelect: () => onBrowser(`http://localhost:${p.host}`),
      })),
      'separator',
      running
        ? { label: 'Stop', icon: Square, onSelect: () => void act('container', c.id, 'stop') }
        : { label: 'Start', icon: Play, onSelect: () => void act('container', c.id, paused ? 'unpause' : 'start') },
      { label: 'Restart', icon: RotateCw, onSelect: () => void act('container', c.id, 'restart') },
      ...(running ? [{ label: 'Pause', icon: Pause, onSelect: () => void act('container', c.id, 'pause') }] : []),
      'separator',
      { label: 'Copy ID', icon: Copy, onSelect: () => void navigator.clipboard.writeText(c.id) },
      {
        label: 'Remove',
        icon: Trash2,
        danger: true,
        onSelect: () => void act('container', c.id, 'remove', `Remove ${c.name}?`),
      },
    ];
    openMenu(event, items);
  }

  function composeMenu(event: MouseEvent, project: string) {
    openMenu(event, [
      {
        label: 'Compose logs',
        icon: ScrollText,
        onSelect: () =>
          onTerminal(
            ['docker', 'compose', '--project-name', project, 'logs', '--follow', '--tail', '200'],
            `logs ${project}`,
          ),
      },
      'separator',
      { label: 'Compose start', icon: Play, onSelect: () => void act('compose', project, 'start') },
      { label: 'Compose stop', icon: Square, onSelect: () => void act('compose', project, 'stop') },
      { label: 'Compose restart', icon: RotateCw, onSelect: () => void act('compose', project, 'restart') },
      'separator',
      {
        label: 'Compose down',
        icon: Trash2,
        danger: true,
        onSelect: () => void act('compose', project, 'down', `Take ${project} down? Its containers and networks go.`),
      },
    ]);
  }

  if (!data) return <p className="px-3 py-2 text-xs text-muted">Reading Docker…</p>;
  if (data.error) {
    return (
      <div className="flex flex-col gap-2 px-3 py-2 text-xs">
        <p className="text-muted">{data.error}</p>
        {data.error.includes('not running') && (
          <p className="text-faint">Start Docker Desktop (or colima), then reload.</p>
        )}
        <IconButton label="Reload" size="sm" onClick={() => void load()} className="self-start">
          <RotateCw />
        </IconButton>
      </div>
    );
  }

  // Containers: Compose projects first, then the others.
  const groups = new Map<string, DockerContainer[]>();
  const loose: DockerContainer[] = [];
  for (const c of data.containers) {
    if (c.composeProject) groups.set(c.composeProject, [...(groups.get(c.composeProject) ?? []), c]);
    else loose.push(c);
  }
  const repositories = new Map<string, DockerOverview['images']>();
  for (const image of data.images)
    repositories.set(image.repository, [...(repositories.get(image.repository) ?? []), image]);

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
      onOpen={() => onTerminal(['docker', 'logs', '--follow', '--tail', '500', c.name], `logs ${c.name}`)}
      trailing={c.ports[0] ? <span className="text-[11px] text-faint tabular-nums">:{c.ports[0].host}</span> : null}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-2 text-[13px] select-none">
      {error && <p className="mx-3 mb-1 rounded bg-danger/10 px-2 py-1 text-xs text-danger">{error}</p>}

      <Header
        icon={Container}
        title="Containers"
        count={data.containers.length}
        open={open.has('containers')}
        onToggle={() => toggle('containers')}
        actions={
          <IconButton label="Reload" size="sm" onClick={() => void load()}>
            <RotateCw />
          </IconButton>
        }
      />
      {open.has('containers') && (
        <>
          {[...groups].map(([project, list]) => {
            const key = `compose:${project}`;
            const running = list.filter((c) => c.state === 'running').length;
            return (
              <div key={key}>
                <Row
                  depth={1}
                  icon={<Boxes className="size-4 text-muted" />}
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
          {data.containers.length === 0 && <Empty>No container.</Empty>}
        </>
      )}

      <Header
        icon={Layers}
        title="Images"
        count={data.images.length}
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
                icon={<Layers className="size-4 text-muted" />}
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
                            icon: FileSearch,
                            onSelect: () => onTerminal(['docker', 'image', 'inspect', name], `inspect ${name}`),
                          },
                          { label: 'Pull', icon: RotateCw, onSelect: () => void act('image', name, 'pull') },
                          { label: 'Copy name', icon: Copy, onSelect: () => void navigator.clipboard.writeText(name) },
                          'separator',
                          {
                            label: 'Remove',
                            icon: Trash2,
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
        icon={HardDrive}
        title="Volumes"
        count={data.volumes.length}
        open={open.has('volumes')}
        onToggle={() => toggle('volumes')}
      />
      {open.has('volumes') &&
        data.volumes.map((v) => (
          <Row
            key={v.name}
            depth={1}
            icon={<HardDrive className="size-4 text-muted" />}
            label={v.name}
            detail={v.composeProject ?? v.driver}
            busy={busy === `volume:${v.name}`}
            onMenu={(e) =>
              openMenu(e, [
                {
                  label: 'Inspect',
                  icon: FileSearch,
                  onSelect: () => onTerminal(['docker', 'volume', 'inspect', v.name], `inspect ${v.name}`),
                },
                'separator',
                {
                  label: 'Remove',
                  icon: Trash2,
                  danger: true,
                  onSelect: () => void act('volume', v.name, 'remove', `Remove the volume ${v.name} and its data?`),
                },
              ])
            }
          />
        ))}

      <Header
        icon={Network}
        title="Networks"
        count={data.networks.length}
        open={open.has('networks')}
        onToggle={() => toggle('networks')}
      />
      {open.has('networks') &&
        data.networks.map((n) => (
          <Row
            key={n.id}
            depth={1}
            icon={<Network className="size-4 text-muted" />}
            label={n.name}
            detail={n.driver}
            faded={n.builtin}
            busy={busy === `network:${n.name}`}
            onMenu={(e) =>
              openMenu(e, [
                {
                  label: 'Inspect',
                  icon: FileSearch,
                  onSelect: () => onTerminal(['docker', 'network', 'inspect', n.name], `inspect ${n.name}`),
                },
                'separator',
                {
                  label: 'Remove',
                  icon: Trash2,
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
  icon: LucideIcon;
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
        className="flex min-w-0 flex-1 items-center gap-1 text-[11px] font-semibold tracking-wide text-muted uppercase hover:text-foreground"
      >
        <ChevronRight className={`size-3.5 shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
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
        <ChevronRight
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
  if (state === 'running') return <Play className="size-3.5 fill-success text-success" />;
  if (state === 'paused') return <Pause className="size-3.5 text-warning" />;
  if (state === 'restarting') return <RotateCw className="size-3.5 animate-spin text-warning" />;
  return <Square className="size-3 fill-danger/70 text-danger/70" />;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="py-1 pl-9 text-xs text-faint">{children}</p>;
}
