import {
  ArrowClockwiseIcon,
  ArrowDownIcon,
  CpuIcon,
  HourglassIcon,
  MemoryIcon,
  PlugIcon,
  SquareIcon,
  StackIcon,
  XIcon,
} from '@getnothing/icons';
import { useEffect, useRef, useState } from 'react';

import { type AgentKind, api, type McpProcess, type Resources, type WatchdogStatus } from '@/lib/api';
import { baseName, formatBytes, formatDuration } from '@/lib/format';
import { useInterval } from '@/lib/interval';
import { notify } from '@/lib/notify';
import { MACHINE } from '@/lib/platform';
import { cancelLaunch, LEVEL_LABELS, startAnyway, useWatchdog } from '@/lib/watchdog';

import { Metric, Sparkline } from '../DockerMonitor';
import { useOverlay } from '../Overlay';
import { ProviderIcon } from '../ProviderIcon';
import { SkeletonList } from '../Skeleton';
import { Button, IconButton } from '../ui';
import { PanelHeader, Segment } from './Segment';

const TONES = { ok: '', busy: 'text-warning', critical: 'text-danger' } as const;
const DOTS = { ok: 'bg-success', busy: 'bg-warning', critical: 'bg-danger' } as const;

/**
 * Memory and CPU of AVA Code and of each running agent, and the watchdog's state: amber when the machine is busy, coral
 * when it is critical and agent starts wait. Entering critical shows one quiet toast, to see the heaviest agents.
 */
export function ResourcesSegment() {
  const dog = useWatchdog();
  const level = dog?.enabled ? dog.level : 'ok';
  const [signal, setSignal] = useState(0);
  const before = useRef(level);
  const reason = dog?.reason ?? undefined;
  useEffect(() => {
    const was = before.current;
    before.current = level;
    if (level !== 'critical' || was === 'critical') return;
    notify.warning(
      'New agents wait for resources',
      reason ? `${reason}.` : `Your ${MACHINE} is short of resources.`,
      { label: 'Show agents', onClick: () => setSignal((n) => n + 1) },
      { id: 'watchdog' },
    );
  }, [level, reason]);
  const waiting = dog?.queue.length ?? 0;
  const agents = dog?.sample.agents ?? 0;

  return (
    <Segment
      label="Resources"
      title={level === 'ok' ? 'Resources' : `Resources: ${LEVEL_LABELS[level].toLowerCase()}. ${reason ?? ''}`}
      align="right"
      width={560}
      openSignal={signal}
      button={
        <>
          <MemoryIcon className={`size-3.5 ${TONES[level]}`} />
          {level !== 'ok' && <span className={TONES[level]}>{LEVEL_LABELS[level]}</span>}
          {agents > 0 && <span className="tabular-nums">{formatBytes(dog?.sample.agentsMemory ?? 0)}</span>}
          {waiting > 0 && (
            <span className="flex items-center gap-1 text-warning tabular-nums">
              <HourglassIcon className="size-3" />
              {waiting}
            </span>
          )}
        </>
      }
    >
      {() => <ResourcesPanel dog={dog} />}
    </Segment>
  );
}

/** About three minutes of history, one sample every 3 s. */
const SAMPLES = 60;
const EVERY = 3_000;

type Series = { cpu: number[]; memory: number[] };
type Sort = 'memory' | 'cpu';

/** One line of the list: AVA Code itself or an agent with everything it started. */
type Row = {
  key: string;
  /** An agent's own process, which Stop ends; null for AVA Code. */
  pid: number | null;
  kind: AgentKind | null;
  name: string;
  detail: string;
  title: string;
  cpu: number;
  memory: number;
  /** The MCP servers it started, shown under it. */
  mcp?: McpProcess[];
  /** A server AVA runs once for a project's sessions. */
  shared?: boolean;
};

const push = (values: number[] | undefined, value: number) => [...(values ?? []), value].slice(-SAMPLES);

function ResourcesPanel({ dog }: { dog: WatchdogStatus | null }) {
  const [resources, setResources] = useState<Resources | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [sort, setSort] = useState<Sort>('memory');
  const [hover, setHover] = useState<number | null>(null);
  // Kept only while the panel is open, a bounded number of points: per process and for the total.
  const history = useRef(new Map<string, Series>());

  function load() {
    setRefreshing(true);
    api.resources().then(
      (r) => {
        const rows: [string, number, number][] = [
          ['app', r.app.cpu, r.app.memory],
          ...r.agents.map((a): [string, number, number] => [String(a.pid), a.load.cpu, a.load.memory]),
        ];
        const total = { cpu: 0, memory: 0 };
        const seen = new Set<string>();
        for (const [key, cpu, memory] of rows) {
          const before = history.current.get(key);
          history.current.set(key, { cpu: push(before?.cpu, cpu), memory: push(before?.memory, memory) });
          seen.add(key);
          total.cpu += cpu;
          total.memory += memory;
        }
        const before = history.current.get('total');
        history.current.set('total', { cpu: push(before?.cpu, total.cpu), memory: push(before?.memory, total.memory) });
        for (const key of history.current.keys()) if (key !== 'total' && !seen.has(key)) history.current.delete(key);
        setResources(r);
        setRefreshing(false);
      },
      () => setRefreshing(false),
    );
  }
  useInterval(load, EVERY);

  const total = history.current.get('total') ?? { cpu: [], memory: [] };
  const at = hover ?? total.memory.length - 1;
  const memory = total.memory[at] ?? 0;
  const cpu = total.cpu[at] ?? 0;
  const mac = resources?.totalMemory ?? 0;
  const appMemory = resources?.app.memory ?? 0;
  const agentsMemory = resources?.agents.reduce((sum, a) => sum + a.load.memory, 0) ?? 0;
  const sum = appMemory + agentsMemory || 1;

  const rows: Row[] = resources
    ? [
        {
          key: 'app',
          pid: null,
          kind: null,
          name: 'AVA Code',
          detail: 'this app',
          title: 'AVA Code and the processes it started',
          cpu: resources.app.cpu,
          memory: resources.app.memory,
        },
        ...resources.agents.map((a) => ({
          key: String(a.pid),
          pid: a.pid,
          kind: a.kind,
          name: a.folder ? baseName(a.folder) : 'Unknown folder',
          detail: formatDuration(a.elapsed),
          title: `${a.cwd ?? ''}\npid ${a.pid} · ${a.processes} processes`,
          cpu: a.load.cpu,
          memory: a.load.memory,
          mcp: a.mcp,
        })),
        ...(resources.sharedMcp ?? []).map((m) => ({
          key: `mcp-${m.pid}`,
          pid: null,
          kind: null,
          name: m.name,
          detail: `shared · ${m.clients} ${m.clients === 1 ? 'agent' : 'agents'}`,
          title: `MCP server shared between sessions\npid ${m.pid}`,
          cpu: m.load.cpu,
          memory: m.load.memory,
          shared: true,
        })),
      ]
    : [];
  const mcpServers = [
    ...(resources?.agents.flatMap((a) => a.mcp ?? []) ?? []),
    ...(resources?.sharedMcp ?? []).map((m) => ({ pid: m.pid, name: m.name, load: m.load, processes: 1 })),
  ];
  const mcpMemory = mcpServers.reduce((sum, m) => sum + m.load.memory, 0);
  rows.sort((a, b) => b[sort] - a[sort]);
  const peak = Math.max(...rows.map((r) => r.memory), 1);

  return (
    <>
      <PanelHeader title="Resources">
        <span className="text-[11px] text-faint">Last {Math.round((SAMPLES * EVERY) / 60_000)} min</span>
        <button
          type="button"
          aria-label="Refresh"
          title="Refresh"
          onClick={load}
          className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
        >
          <ArrowClockwiseIcon className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </PanelHeader>

      <div className="overflow-y-auto">
        {dog && <Machine dog={dog} />}
        <div className="grid grid-cols-2 gap-1.5 border-b border-border p-3">
          <Metric
            icon={MemoryIcon}
            label="Memory"
            value={formatBytes(memory)}
            detail={
              mac
                ? `${((memory / mac) * 100).toFixed(1)}% of the ${MACHINE}'s ${formatBytes(mac)}`
                : 'AVA Code and its agents'
            }
          >
            <Sparkline series={[total.memory]} fit hover={hover} onHover={setHover} />
          </Metric>
          <Metric
            icon={CpuIcon}
            label="CPU"
            value={`${cpu.toFixed(1)}%`}
            detail={`of one core · ${resources?.agents.length ?? 0} agents running`}
          >
            <Sparkline series={[total.cpu]} hover={hover} onHover={setHover} />
          </Metric>
          <div className="col-span-2 flex flex-col gap-1.5 pt-1.5">
            <div className="flex h-1.5 gap-[2px] overflow-hidden rounded-full" aria-hidden="true">
              <span className="bg-border-strong" style={{ width: `${(appMemory / sum) * 100}%` }} />
              <span className="flex-1 bg-accent" />
            </div>
            <div className="flex gap-4 text-[11px] text-muted">
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-[2px] bg-border-strong" />
                AVA Code <span className="text-foreground tabular-nums">{formatBytes(appMemory)}</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-[2px] bg-accent" />
                Agents <span className="text-foreground tabular-nums">{formatBytes(agentsMemory)}</span>
              </span>
              {mcpServers.length > 0 && (
                <span className="flex items-center gap-1.5" title="MCP servers the agents started, in their memory">
                  <PlugIcon className="size-3 text-faint" />
                  {mcpServers.length} MCP servers{' '}
                  <span className="text-foreground tabular-nums">{formatBytes(mcpMemory)}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="sticky top-0 z-10 grid grid-cols-[1fr_72px_60px_96px_24px] items-center gap-3 border-b border-border bg-panel px-3 py-1.5 text-[11px] text-muted">
          <span>Process</span>
          <span />
          <SortButton label="CPU" active={sort === 'cpu'} onClick={() => setSort('cpu')} />
          <SortButton label="Memory" active={sort === 'memory'} onClick={() => setSort('memory')} />
          <span />
        </div>
        {resources === null && <SkeletonList dense rows={3} label="Reading processes" />}
        {resources?.agents.length === 0 && (
          <p className="px-3 py-3 text-xs text-muted">No Claude Code or Codex session is running.</p>
        )}
        {rows.map((row) => (
          <ProcessRow key={row.key} row={row} peak={peak} series={history.current.get(row.key)} />
        ))}
      </div>
    </>
  );
}

function SortButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Sort by ${label.toLowerCase()}`}
      className={`flex items-center justify-end gap-0.5 transition-colors duration-100 hover:text-foreground ${active ? 'text-foreground' : ''}`}
    >
      {active && <ArrowDownIcon className="size-3" />}
      {label}
    </button>
  );
}

const noHover = () => {};

function ProcessRow({ row, peak, series }: { row: Row; peak: number; series: Series | undefined }) {
  const { confirm } = useOverlay();
  async function stop(pid: number) {
    const sure = await confirm({
      title: `Stop ${row.kind ? 'this agent' : 'this process'}?`,
      body: `${row.name} (pid ${pid}) ends now, with everything it started. Its conversation can be resumed later.`,
      confirmLabel: 'Stop',
      danger: true,
    });
    if (!sure) return;
    api.stopAgentProcess(pid).then(
      () => notify.success('Agent stopped', row.name),
      (e: unknown) => notify.error('Couldn’t stop the agent', e),
    );
  }
  return (
    <>
      <div
        className="group/row grid grid-cols-[1fr_72px_60px_96px_24px] items-center gap-3 px-3 py-1.5 transition-colors duration-100 hover:bg-hover"
        title={row.title}
      >
        <span className="flex min-w-0 items-center gap-2">
          {row.kind && <ProviderIcon kind={row.kind} />}
          {!row.kind && row.shared && <PlugIcon className="size-4 shrink-0 text-success" />}
          {!row.kind && !row.shared && <StackIcon className="size-4 shrink-0 text-muted" />}
          <span className="truncate">{row.name}</span>
          <span className="shrink-0 text-xs text-faint tabular-nums">{row.detail}</span>
        </span>
        <Sparkline series={[series?.memory ?? []]} fit height={18} hover={null} onHover={noHover} />
        <span className="text-right text-xs tabular-nums">{row.cpu.toFixed(1)}%</span>
        <span className="flex flex-col items-end gap-1">
          <span className="text-xs tabular-nums">{formatBytes(row.memory)}</span>
          <span className="h-[3px] w-full overflow-hidden rounded-full bg-border" aria-hidden="true">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${(row.memory / peak) * 100}%` }} />
          </span>
        </span>
        {row.pid === null ? (
          <span />
        ) : (
          <IconButton
            size="sm"
            label="Stop this agent"
            className="opacity-0 group-hover/row:opacity-100 hover:text-danger focus-visible:opacity-100"
            onClick={() => void stop(row.pid ?? 0)}
          >
            <SquareIcon variant="fill" className="size-3!" />
          </IconButton>
        )}
      </div>
      {row.mcp?.map((m) => (
        <div
          key={m.pid}
          title={`MCP server started by this agent\npid ${m.pid} · ${m.processes} processes`}
          className="grid grid-cols-[1fr_72px_60px_96px_24px] items-center gap-3 py-1 pr-3 pl-9 text-xs text-muted"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <PlugIcon className="size-3 shrink-0 text-faint" />
            <span className="truncate">{m.name}</span>
          </span>
          <span />
          <span className="text-right tabular-nums">{m.load.cpu.toFixed(1)}%</span>
          <span className="text-right tabular-nums">{formatBytes(m.load.memory)}</span>
          <span />
        </div>
      ))}
    </>
  );
}

/** The watchdog's reading: the state and why, CPU, memory, swap, the agents' share, and the starts waiting. */
function Machine({ dog }: { dog: WatchdogStatus }) {
  const s = dog.sample;
  const level = dog.enabled ? dog.level : 'ok';
  const memory = s.memoryTotal ? (s.memoryUsed / s.memoryTotal) * 100 : 0;
  const share = s.memoryTotal ? (s.agentsMemory / s.memoryTotal) * 100 : 0;
  let summary = `Agents start as soon as you ask.`;
  if (!dog.enabled) summary = 'The watchdog is off: agents always start at once.';
  else if (dog.hold) summary = `${dog.hold}. New agents wait in line.`;
  else if (dog.reason) summary = `${dog.reason}. Agents still start.`;
  const stats: [string, string, string][] = [
    ['CPU', `${Math.round(s.cpu)}%`, `all ${s.cores} cores`],
    ['Memory', `${Math.round(memory)}%`, `${formatBytes(s.memoryUsed)} of ${formatBytes(s.memoryTotal)}`],
    [
      'Swap',
      s.swapUsed ? formatBytes(s.swapUsed) : 'None',
      s.pressure === 'normal' ? 'pressure normal' : `pressure ${s.pressure}`,
    ],
    ['Agents', String(s.agents), `${Math.round(share)}% of memory · ${Math.round(s.agentsCpu)}% CPU`],
  ];
  return (
    <div className="flex flex-col gap-2.5 border-b border-border p-3">
      <div className="flex items-center gap-2">
        <span className={`size-2 shrink-0 rounded-full ${DOTS[level]}`} />
        <span className={`font-medium ${TONES[level]}`}>{dog.enabled ? LEVEL_LABELS[level] : 'Off'}</span>
        <span className="min-w-0 truncate text-xs text-muted" title={summary}>
          {summary}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {stats.map(([label, value, detail]) => (
          <div key={label} className="flex min-w-0 flex-col gap-0.5 rounded-md bg-window/60 px-2.5 py-1.5">
            <span className="text-[11px] text-muted">{label}</span>
            <span className="font-medium tabular-nums">{value}</span>
            <span className="truncate text-[10px] text-faint tabular-nums" title={detail}>
              {detail}
            </span>
          </div>
        ))}
      </div>
      {dog.queue.length > 0 && (
        <div className="flex flex-col">
          <span className="pb-1 text-[11px] text-muted">Waiting to start · first in, first out</span>
          {dog.queue.map((w, i) => (
            <div key={w.ticket} className="flex h-8 items-center gap-2 rounded-md px-1 hover:bg-hover">
              <HourglassIcon className="size-3.5 shrink-0 text-warning" />
              <span className="w-4 shrink-0 text-xs text-faint tabular-nums">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate">{w.label}</span>
              <span className="shrink-0 text-xs text-faint tabular-nums">{waitedFor(w.since)}</span>
              <Button className="h-6 px-2 text-xs" onClick={() => startAnyway(w.ticket)}>
                Start anyway
              </Button>
              <IconButton size="sm" label="Cancel this start" onClick={() => cancelLaunch(w.ticket)}>
                <XIcon className="size-3.5" />
              </IconButton>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function waitedFor(since: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
  return seconds < 60 ? `${seconds}s` : formatDuration(seconds);
}
