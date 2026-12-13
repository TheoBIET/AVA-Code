import {
  ArrowClockwiseIcon,
  ArrowsDownUpIcon,
  CopyIcon,
  CpuIcon,
  DotsThreeIcon,
  FileMagnifyingGlassIcon,
  GlobeIcon,
  MemoryIcon,
  PackageIcon,
  PauseIcon,
  PlayIcon,
  ScrollIcon,
  SquareIcon,
  TerminalWindowIcon,
  TrashIcon,
} from '@getnothing/icons';
import { type MouseEvent, useCallback, useEffect, useState } from 'react';

import { formatMemory, formatRate, type Sample, useDockerStats } from '@/lib/dockerStats';
import { foregroundInterval } from '@/lib/interval';
import { type DockerContainer, type DockerKind, type DockerOverview, dockerAction, dockerOverview } from '@/lib/native';
import { optimistic } from '@/lib/optimistic';
import { MACHINE } from '@/lib/platform';

import { type MenuItem, useOverlay } from './Overlay';
import { Skeleton } from './Skeleton';
import { IconButton } from './ui';

/** Docker's overview for a project, read every 5 s while shown and the window has focus. */
export function useDockerOverview(projectId: string | null) {
  const [data, setData] = useState<DockerOverview | null>(null);
  const load = useCallback(async () => setData(await dockerOverview(projectId)), [projectId]);
  useEffect(() => {
    void load();
    return foregroundInterval(() => void load(), 5000);
  }, [load]);
  return { data, load, setData };
}

type Overview = ReturnType<typeof useDockerOverview>;

/** How a failed action's toast says it: "Couldn’t take down the Compose project". */
const VERBS: Record<string, string> = { unpause: 'resume', up: 'start', down: 'take down' };
const NOUNS: Record<DockerKind, string> = {
  container: 'the container',
  compose: 'the Compose project',
  composefile: 'the Compose file',
  image: 'the image',
  volume: 'the volume',
  network: 'the network',
  system: 'Docker',
};

/** The state Docker will report once `action` is done, to show at once; null when there is nothing to guess. */
function guess(kind: DockerKind, target: string, action: string): ((data: DockerOverview) => DockerOverview) | null {
  const states: Record<string, string> = { start: 'running', unpause: 'running', stop: 'exited', pause: 'paused' };
  if (kind === 'container' && action === 'remove') {
    return (d) => ({ ...d, containers: d.containers.filter((c) => c.id !== target) });
  }
  const state = states[action];
  if (kind === 'container' && state) {
    return (d) => ({ ...d, containers: d.containers.map((c) => (c.id === target ? { ...c, state } : c)) });
  }
  if (action !== 'remove') return null;
  if (kind === 'image') {
    return (d) => ({ ...d, images: d.images.filter((i) => `${i.repository}:${i.tag}` !== target && i.id !== target) });
  }
  if (kind === 'volume') return (d) => ({ ...d, volumes: d.volumes.filter((v) => v.name !== target) });
  if (kind === 'network') return (d) => ({ ...d, networks: d.networks.filter((n) => n.name !== target) });
  return null;
}

export type Opener = {
  onTerminal: (command: string[], title: string) => void;
  onBrowser: (url: string) => void;
};

/**
 * The actions on Docker's things, their menus, and which one is busy. Starting, stopping and removing show at once;
 * a failure says why in a toast, with Retry, and Docker, read again, puts things back.
 */
export function useDockerActions({ load, setData }: Overview, { onTerminal, onBrowser }: Opener) {
  const [busy, setBusy] = useState<string | null>(null);
  const { openMenu, confirm } = useOverlay();

  async function act(kind: DockerKind, target: string, action: string, ask?: string) {
    if (ask) {
      const ok = await confirm({ title: ask, body: 'This cannot be undone.', confirmLabel: 'Remove', danger: true });
      if (!ok) return;
    }
    const change = guess(kind, target, action);
    setBusy(`${kind}:${target}`);
    await optimistic({
      apply: () => {
        if (change) setData((d) => d && change(d));
      },
      call: () => dockerAction(kind, target, action),
      error: `Couldn’t ${VERBS[action] ?? action} ${NOUNS[kind]}`,
    });
    setBusy(null);
    void load();
  }

  const logs = (c: DockerContainer) =>
    onTerminal(['docker', 'logs', '--follow', '--tail', '500', c.name], `logs ${c.name}`);

  function containerMenu(event: MouseEvent, c: DockerContainer) {
    const running = c.state === 'running';
    const paused = c.state === 'paused';
    const items: MenuItem[] = [
      { label: 'View logs', icon: ScrollIcon, onSelect: () => logs(c) },
      {
        label: 'Attach shell',
        icon: TerminalWindowIcon,
        disabled: !running,
        onSelect: () =>
          onTerminal(
            ['docker', 'exec', '-it', c.name, 'sh', '-c', 'command -v bash >/dev/null && exec bash || exec sh'],
            c.name,
          ),
      },
      {
        label: 'Inspect',
        icon: FileMagnifyingGlassIcon,
        onSelect: () => onTerminal(['docker', 'inspect', c.name], `inspect ${c.name}`),
      },
      ...c.ports.map((p) => ({
        label: `Open localhost:${p.host}`,
        icon: GlobeIcon,
        onSelect: () => onBrowser(`http://localhost:${p.host}`),
      })),
      'separator',
      running
        ? { label: 'Stop', icon: SquareIcon, onSelect: () => void act('container', c.id, 'stop') }
        : { label: 'Start', icon: PlayIcon, onSelect: () => void act('container', c.id, paused ? 'unpause' : 'start') },
      { label: 'Restart', icon: ArrowClockwiseIcon, onSelect: () => void act('container', c.id, 'restart') },
      ...(running ? [{ label: 'Pause', icon: PauseIcon, onSelect: () => void act('container', c.id, 'pause') }] : []),
      'separator',
      { label: 'Copy ID', icon: CopyIcon, onSelect: () => void navigator.clipboard.writeText(c.id) },
      {
        label: 'Remove',
        icon: TrashIcon,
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
        icon: ScrollIcon,
        onSelect: () =>
          onTerminal(
            ['docker', 'compose', '--project-name', project, 'logs', '--follow', '--tail', '200'],
            `logs ${project}`,
          ),
      },
      'separator',
      { label: 'Compose start', icon: PlayIcon, onSelect: () => void act('compose', project, 'start') },
      { label: 'Compose stop', icon: SquareIcon, onSelect: () => void act('compose', project, 'stop') },
      { label: 'Compose restart', icon: ArrowClockwiseIcon, onSelect: () => void act('compose', project, 'restart') },
      'separator',
      {
        label: 'Compose down',
        icon: TrashIcon,
        danger: true,
        onSelect: () => void act('compose', project, 'down', `Take ${project} down? Its containers and networks go.`),
      },
    ]);
  }

  return { busy, act, logs, containerMenu, composeMenu, openMenu };
}

export type DockerActions = ReturnType<typeof useDockerActions>;

/**
 * A small line chart of one or two series over the last samples. Hovering reads a sample: `onHover` gives its index.
 * The first series is filled; the second is a thinner line.
 */
export function Sparkline({
  series,
  max,
  fit = false,
  height = 36,
  hover,
  onHover,
}: {
  series: number[][];
  /** The top of the scale; the largest value when not given. */
  max?: number;
  /** Scale to the range of the values rather than from zero: for figures that move little, like memory. */
  fit?: boolean;
  height?: number;
  hover: number | null;
  onHover: (index: number | null) => void;
}) {
  const width = 200;
  const count = Math.max(2, ...series.map((s) => s.length));
  const all = series.flat();
  const low = fit && all.length ? Math.min(...all) : 0;
  const high = Math.max(max ?? 0, ...all, 1e-9);
  const top = low + (high - low || high) * (max ? 1 : 1.15);
  const x = (i: number, length: number) => ((i + count - length) / (count - 1)) * width;
  const y = (v: number) => height - 1 - ((v - low) / (top - low)) * (height - 3);
  const path = (values: number[]) => values.map((v, i) => `${i ? 'L' : 'M'}${x(i, values.length)},${y(v)}`).join('');
  const first = series[0] ?? [];
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="block w-full overflow-visible"
      style={{ height }}
      onMouseMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        const i = Math.round(((e.clientX - box.left) / box.width) * (count - 1)) - (count - first.length);
        onHover(i >= 0 && i < first.length ? i : null);
      }}
      onMouseLeave={() => onHover(null)}
      aria-hidden
    >
      <line x1={0} x2={width} y1={height - 0.5} y2={height - 0.5} className="stroke-border" strokeWidth={1} />
      {first.length > 1 && (
        <path
          d={`${path(first)}L${x(first.length - 1, first.length)},${height}L${x(0, first.length)},${height}Z`}
          className="fill-accent/12"
        />
      )}
      {series.map((values, i) =>
        values.length > 1 ? (
          <path
            key={i}
            d={path(values)}
            fill="none"
            vectorEffect="non-scaling-stroke"
            strokeWidth={i === 0 ? 1.75 : 1.25}
            strokeLinejoin="round"
            className={i === 0 ? 'stroke-accent' : 'stroke-muted'}
            strokeDasharray={i === 0 ? undefined : '3 2'}
          />
        ) : null,
      )}
      {hover !== null && (
        <line
          x1={x(hover, first.length)}
          x2={x(hover, first.length)}
          y1={0}
          y2={height}
          vectorEffect="non-scaling-stroke"
          className="stroke-border-strong"
          strokeWidth={1}
        />
      )}
    </svg>
  );
}

/** A metric: its name, its value now (or at the hovered sample), and its chart. */
export function Metric({
  icon: Icon,
  label,
  value,
  detail,
  children,
}: {
  icon: typeof CpuIcon;
  label: string;
  value: string;
  detail?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md bg-window/60 px-2.5 pt-2 pb-1.5">
      <div className="flex items-baseline gap-1.5 text-[11px]">
        <Icon className="size-3 shrink-0 self-center text-faint" />
        <span className="text-muted">{label}</span>
        <span className="ml-auto truncate font-medium text-foreground tabular-nums">{value}</span>
      </div>
      {children}
      {detail && <span className="truncate text-[10px] text-faint tabular-nums">{detail}</span>}
    </div>
  );
}

export function StateDot({ state }: { state: string }) {
  let color = 'bg-danger/70';
  if (state === 'running') color = 'bg-success shadow-[0_0_0_3px] shadow-success/20';
  else if (state === 'paused' || state === 'restarting') color = 'bg-warning';
  return <span className={`size-2 shrink-0 rounded-full ${color}`} />;
}

/** A container as a monitoring card: its state, image, ports, and CPU, memory and network over the last minutes. */
export function ContainerCard({
  container: c,
  samples,
  actions,
  opener,
  compact = false,
}: {
  container: DockerContainer;
  samples: Sample[];
  actions: DockerActions;
  opener: Opener;
  /** In the explorer: the figures on one line, one small chart. */
  compact?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const running = c.state === 'running';
  const at: Sample | undefined = samples[hover ?? samples.length - 1];
  const busy = actions.busy === `container:${c.id}`;

  return (
    <div
      onContextMenu={(e) => {
        e.preventDefault();
        actions.containerMenu(e, c);
      }}
      className={`@container flex flex-col rounded-lg border border-border bg-panel ${compact ? 'gap-2 p-2.5' : 'gap-2.5 p-3'} transition-colors duration-100 hover:border-border-strong ${busy ? 'animate-pulse' : ''}`}
    >
      <div className="flex items-center gap-2">
        <StateDot state={c.state} />
        <button
          type="button"
          onClick={() => actions.logs(c)}
          title={`${c.name}\n${c.image}\nOpen its logs`}
          className="min-w-0 truncate text-left text-[13px] font-medium hover:underline hover:underline-offset-2"
        >
          {c.composeService ?? c.name}
        </button>
        <span className="min-w-0 truncate text-[11px] text-faint">{c.status}</span>
        <div className="ml-auto flex shrink-0 items-center">
          {running ? (
            <IconButton
              label="Stop"
              size="sm"
              disabled={busy}
              onClick={() => void actions.act('container', c.id, 'stop')}
            >
              <SquareIcon />
            </IconButton>
          ) : (
            <IconButton
              label="Start"
              size="sm"
              disabled={busy}
              onClick={() => void actions.act('container', c.id, c.state === 'paused' ? 'unpause' : 'start')}
            >
              <PlayIcon />
            </IconButton>
          )}
          <IconButton label="More" size="sm" onClick={(e) => actions.containerMenu(e, c)}>
            <DotsThreeIcon />
          </IconButton>
        </div>
      </div>

      <div className="-mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <span className="min-w-0 truncate font-mono">{c.image}</span>
        {c.ports.map((p) => (
          <button
            key={`${p.host}-${p.container}`}
            type="button"
            title={`Open localhost:${p.host} (→ ${p.container})`}
            onClick={() => opener.onBrowser(`http://localhost:${p.host}`)}
            className="rounded border border-border px-1 font-mono tabular-nums transition-colors duration-100 hover:border-accent hover:text-accent"
          >
            :{p.host}
          </button>
        ))}
      </div>

      {running && compact && (
        <div className="flex flex-col gap-1">
          <div className="grid grid-cols-3 gap-1 text-[11px] tabular-nums">
            <span className="truncate text-muted" title="CPU">
              <CpuIcon className="mr-1 inline size-3 text-faint" />
              {at ? `${at.cpu.toFixed(1)}%` : '…'}
            </span>
            <span className="truncate text-muted" title="Memory">
              <MemoryIcon className="mr-1 inline size-3 text-faint" />
              {at ? formatMemory(at.memory) : '…'}
            </span>
            <span className="truncate text-muted" title="Received">
              <ArrowsDownUpIcon className="mr-1 inline size-3 text-faint" />
              {at ? formatRate(at.rx) : '…'}
            </span>
          </div>
          <Sparkline series={[samples.map((s) => s.cpu)]} height={22} hover={hover} onHover={setHover} />
        </div>
      )}
      {running && !compact && (
        <div className="grid grid-cols-1 gap-1.5 @[34rem]:grid-cols-3">
          <Metric icon={CpuIcon} label="CPU" value={at ? `${at.cpu.toFixed(1)}%` : '…'}>
            <Sparkline series={[samples.map((s) => s.cpu)]} hover={hover} onHover={setHover} />
          </Metric>
          <Metric
            icon={MemoryIcon}
            label="Memory"
            value={at ? formatMemory(at.memory) : '…'}
            detail={at ? `of ${formatMemory(at.memoryLimit)} · ${at.pids} processes` : undefined}
          >
            <Sparkline series={[samples.map((s) => s.memory)]} hover={hover} onHover={setHover} />
          </Metric>
          <Metric
            icon={ArrowsDownUpIcon}
            label="Network"
            value={at ? `↓ ${formatRate(at.rx)}` : '…'}
            detail={at ? `↑ ${formatRate(at.tx)} sent (dashed)` : undefined}
          >
            <Sparkline series={[samples.map((s) => s.rx), samples.map((s) => s.tx)]} hover={hover} onHover={setHover} />
          </Metric>
        </div>
      )}
    </div>
  );
}

/** What the containers shown use together, as figures. */
export function DockerSummary({ containers, stats }: { containers: DockerContainer[]; stats: Map<string, Sample[]> }) {
  const running = containers.filter((c) => c.state === 'running');
  const latest = running.flatMap((c) => stats.get(c.id)?.slice(-1) ?? []);
  const cpu = latest.reduce((sum, s) => sum + s.cpu, 0);
  const memory = latest.reduce((sum, s) => sum + s.memory, 0);
  const rx = latest.reduce((sum, s) => sum + s.rx, 0);
  const tiles = [
    { icon: PackageIcon, label: 'Running', value: `${running.length}`, detail: `of ${containers.length}` },
    { icon: CpuIcon, label: 'CPU', value: latest.length ? `${cpu.toFixed(1)}%` : '–', detail: 'of one core' },
    { icon: MemoryIcon, label: 'Memory', value: latest.length ? formatMemory(memory) : '–', detail: 'in use' },
    { icon: ArrowsDownUpIcon, label: 'Network', value: latest.length ? formatRate(rx) : '–', detail: 'received' },
  ];
  return (
    <div className="grid grid-cols-2 gap-1.5 @[40rem]:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="flex flex-col gap-0.5 rounded-lg border border-border bg-panel px-3 py-2">
          <span className="flex items-center gap-1.5 text-[11px] text-muted">
            <t.icon className="size-3 text-faint" />
            {t.label}
          </span>
          <span className="flex items-baseline gap-1">
            <span className="text-[17px] font-semibold tabular-nums">{t.value}</span>
            <span className="truncate text-[11px] text-faint">{t.detail}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** The project's containers in a full tab: the figures, then a card each. */
export function DockerDashboard({ projectId, opener }: { projectId: string; opener: Opener }) {
  const overview = useDockerOverview(projectId);
  const { data } = overview;
  const actions = useDockerActions(overview, opener);
  const stats = useDockerStats();
  const [everything, setEverything] = useState(false);

  if (!data)
    return (
      <div aria-busy="true" aria-label="Reading Docker" className="grid gap-4 p-6 sm:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-44 rounded-xl" />
        ))}
      </div>
    );
  if (data.error) return <p className="p-6 text-muted">{data.error}</p>;
  const containers = data.containers.filter((c) => everything || c.inProject);
  const ordered = [...containers].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'));

  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 p-6">
        <div className="flex items-center gap-3">
          <h2 className="text-[15px] font-semibold">Containers</h2>
          <span className="text-[13px] text-muted">
            {everything
              ? `Everything on this ${MACHINE}`
              : `From the project's ${data.scope?.files.length ?? 0} Docker files`}
          </span>
          <button
            type="button"
            onClick={() => setEverything((e) => !e)}
            className="ml-auto rounded-md px-2 py-1 text-[13px] text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground"
          >
            {everything ? 'Only this project' : 'Show all containers'}
          </button>
        </div>
        <DockerSummary containers={containers} stats={stats} />
        {ordered.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-8 text-center text-[13px] text-muted">
            No container comes from this project yet. Start one from a Compose file in the explorer&rsquo;s Docker view.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 @[48rem]:grid-cols-2">
            {ordered.map((c) => (
              <ContainerCard
                key={c.id}
                container={c}
                samples={stats.get(c.id) ?? []}
                actions={actions}
                opener={opener}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
