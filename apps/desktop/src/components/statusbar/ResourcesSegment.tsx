import { MemoryStick, RotateCw } from 'lucide-react';
import { useRef, useState } from 'react';

import { type AgentProcess, api, type Project, type Resources } from '@/lib/api';
import { groupByProject } from '@/lib/folders';
import { baseName, formatBytes, formatDuration } from '@/lib/format';

import { ProviderIcon } from '../ProviderIcon';
import { SkeletonList } from '../Skeleton';
import { PanelHeader, Segment, useInterval } from './Segment';

/** Memory and CPU of AVA Code and of each running agent, grouped by project. */
export function ResourcesSegment({ projects }: { projects: Project[] }) {
  const [resources, setResources] = useState<Resources | null>(null);
  useInterval(() => void api.resources().then(setResources, () => {}), 30_000);
  const agentsMemory = resources?.agents.reduce((sum, a) => sum + a.load.memory, 0) ?? 0;

  return (
    <Segment
      label="Resources"
      align="right"
      width={460}
      button={
        <>
          <MemoryStick className="size-3.5" />
          {resources && resources.agents.length > 0 && (
            <span className="tabular-nums">{formatBytes(agentsMemory)}</span>
          )}
        </>
      }
    >
      {() => <ResourcesPanel projects={projects} initial={resources} onUpdate={setResources} />}
    </Segment>
  );
}

const SAMPLES = 30;

function ResourcesPanel({
  projects,
  initial,
  onUpdate,
}: {
  projects: Project[];
  initial: Resources | null;
  onUpdate: (r: Resources) => void;
}) {
  const [resources, setResources] = useState(initial);
  const [refreshing, setRefreshing] = useState(false);
  // Memory over the last samples, per process, for the sparklines.
  const history = useRef(new Map<number, number[]>());

  function load() {
    setRefreshing(true);
    api.resources().then(
      (r) => {
        for (const agent of r.agents) {
          const samples = [...(history.current.get(agent.pid) ?? []), agent.load.memory].slice(-SAMPLES);
          history.current.set(agent.pid, samples);
        }
        setResources(r);
        onUpdate(r);
        setRefreshing(false);
      },
      () => setRefreshing(false),
    );
  }
  useInterval(load, 3_000);

  const agentsMemory = resources?.agents.reduce((sum, a) => sum + a.load.memory, 0) ?? 0;
  const appMemory = resources?.app.memory ?? 0;
  const total = agentsMemory + appMemory || 1;
  const groups = groupByProject(resources?.agents ?? [], (a) => a.folder, projects);

  return (
    <>
      <PanelHeader title="Resources">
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

      <div className="flex flex-col gap-2 border-b border-border px-3 py-3">
        <div className="flex gap-4 text-xs">
          <span className="flex items-center gap-1.5 text-muted">
            <span className="size-2 rounded-[2px] bg-border-strong" />
            AVA Code <span className="text-foreground tabular-nums">{formatBytes(appMemory)}</span>
          </span>
          <span className="flex items-center gap-1.5 text-muted">
            <span className="size-2 rounded-[2px] bg-accent" />
            Agents <span className="text-foreground tabular-nums">{formatBytes(agentsMemory)}</span>
          </span>
        </div>
        <div className="flex h-1.5 gap-[2px] overflow-hidden rounded-full" aria-hidden="true">
          <span className="bg-border-strong" style={{ width: `${(appMemory / total) * 100}%` }} />
          <span className="flex-1 bg-accent" />
        </div>
      </div>

      <div className="overflow-y-auto">
        <div className="sticky top-0 grid grid-cols-[1fr_56px_52px_72px] gap-2 border-b border-border bg-panel px-3 py-1.5 text-[11px] text-muted">
          <span>Name</span>
          <span />
          <span className="text-right">CPU</span>
          <span className="text-right">Memory</span>
        </div>
        {resources === null && <SkeletonList dense rows={3} label="Reading processes" />}
        {resources?.agents.length === 0 && (
          <p className="px-3 py-4 text-muted">No Claude Code or Codex session is running.</p>
        )}
        {groups.map((group) => (
          <section key={group.label} className="pb-1">
            <h3 className="px-3 pt-2.5 pb-1 text-[11px] font-medium tracking-[0.04em] text-muted uppercase">
              {group.label}
            </h3>
            {group.items.map((agent) => (
              <ProcessRow key={agent.pid} agent={agent} samples={history.current.get(agent.pid) ?? []} />
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

function ProcessRow({ agent, samples }: { agent: AgentProcess; samples: number[] }) {
  return (
    <div
      className="grid grid-cols-[1fr_56px_52px_72px] items-center gap-2 px-3 py-1.5 hover:bg-hover"
      title={`${agent.cwd ?? ''}\npid ${agent.pid} · ${agent.processes} processes`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <ProviderIcon kind={agent.kind} />
        <span className="truncate">{agent.folder ? baseName(agent.folder) : 'Unknown folder'}</span>
        <span className="shrink-0 text-xs text-faint tabular-nums">{formatDuration(agent.elapsed)}</span>
      </span>
      <Sparkline samples={samples} />
      <span className="text-right text-xs tabular-nums">{agent.load.cpu.toFixed(1)}%</span>
      <span className="text-right text-xs tabular-nums">{formatBytes(agent.load.memory)}</span>
    </div>
  );
}

function Sparkline({ samples }: { samples: number[] }) {
  if (samples.length < 2) return <span />;
  const min = Math.min(...samples);
  const range = Math.max(...samples) - min || 1;
  const points = samples.map((v, i) => `${(i / (samples.length - 1)) * 56},${14 - ((v - min) / range) * 12}`).join(' ');
  return (
    <svg viewBox="0 0 56 16" className="h-4 w-14 text-muted" aria-hidden="true">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
    </svg>
  );
}
