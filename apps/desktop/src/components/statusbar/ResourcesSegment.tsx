import { ArrowDown, Cpu, Layers, MemoryStick, RotateCw } from 'lucide-react';
import { useRef, useState } from 'react';

import { type AgentKind, api, type Resources } from '@/lib/api';
import { baseName, formatBytes, formatDuration } from '@/lib/format';
import { MACHINE } from '@/lib/platform';

import { Metric, Sparkline } from '../DockerMonitor';
import { ProviderIcon } from '../ProviderIcon';
import { SkeletonList } from '../Skeleton';
import { PanelHeader, Segment, useInterval } from './Segment';

/** Memory and CPU of AVA Code and of each running agent, grouped by project. */
export function ResourcesSegment() {
  const [resources, setResources] = useState<Resources | null>(null);
  useInterval(() => void api.resources().then(setResources, () => {}), 30_000);
  const agentsMemory = resources?.agents.reduce((sum, a) => sum + a.load.memory, 0) ?? 0;

  return (
    <Segment
      label="Resources"
      align="right"
      width={560}
      button={
        <>
          <MemoryStick className="size-3.5" />
          {resources && resources.agents.length > 0 && (
            <span className="tabular-nums">{formatBytes(agentsMemory)}</span>
          )}
        </>
      }
    >
      {() => <ResourcesPanel initial={resources} onUpdate={setResources} />}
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
  kind: AgentKind | null;
  name: string;
  detail: string;
  title: string;
  cpu: number;
  memory: number;
};

const push = (values: number[] | undefined, value: number) => [...(values ?? []), value].slice(-SAMPLES);

function ResourcesPanel({ initial, onUpdate }: { initial: Resources | null; onUpdate: (r: Resources) => void }) {
  const [resources, setResources] = useState(initial);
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
        onUpdate(r);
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
          kind: null,
          name: 'AVA Code',
          detail: 'this app',
          title: 'AVA Code and the processes it started',
          cpu: resources.app.cpu,
          memory: resources.app.memory,
        },
        ...resources.agents.map((a) => ({
          key: String(a.pid),
          kind: a.kind,
          name: a.folder ? baseName(a.folder) : 'Unknown folder',
          detail: formatDuration(a.elapsed),
          title: `${a.cwd ?? ''}\npid ${a.pid} · ${a.processes} processes`,
          cpu: a.load.cpu,
          memory: a.load.memory,
        })),
      ]
    : [];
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
          <RotateCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </PanelHeader>

      <div className="overflow-y-auto">
        <div className="grid grid-cols-2 gap-1.5 border-b border-border p-3">
          <Metric
            icon={MemoryStick}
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
            icon={Cpu}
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
            </div>
          </div>
        </div>

        <div className="sticky top-0 z-10 grid grid-cols-[1fr_72px_60px_96px] items-center gap-3 border-b border-border bg-panel px-3 py-1.5 text-[11px] text-muted">
          <span>Process</span>
          <span />
          <SortButton label="CPU" active={sort === 'cpu'} onClick={() => setSort('cpu')} />
          <SortButton label="Memory" active={sort === 'memory'} onClick={() => setSort('memory')} />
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
      {active && <ArrowDown className="size-3" />}
      {label}
    </button>
  );
}

const noHover = () => {};

function ProcessRow({ row, peak, series }: { row: Row; peak: number; series: Series | undefined }) {
  return (
    <div
      className="grid grid-cols-[1fr_72px_60px_96px] items-center gap-3 px-3 py-1.5 transition-colors duration-100 hover:bg-hover"
      title={row.title}
    >
      <span className="flex min-w-0 items-center gap-2">
        {row.kind ? <ProviderIcon kind={row.kind} /> : <Layers className="size-4 shrink-0 text-muted" />}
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
    </div>
  );
}
