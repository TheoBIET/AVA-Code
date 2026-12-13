import {
  ArrowsDownUpIcon,
  CaretRightIcon,
  CpuIcon,
  CurrencyDollarIcon,
  LinkSimpleHorizontalIcon,
  MemoryIcon,
  PulseIcon,
} from '@getnothing/icons';
import { useEffect, useState } from 'react';

import {
  type Project,
  type RailwayCanvas as Canvas,
  type RailwayCliStatus,
  type RailwayOverview,
  type RailwayProject,
  type RailwayUsage,
  api,
  errorMessage,
} from '@/lib/api';
import { RailwayIcon } from '@/lib/brandIcons';
import { keep, peek } from '@/lib/cache';
import { openExternal } from '@/lib/externalLinks';
import { foregroundInterval } from '@/lib/interval';
import { notify } from '@/lib/notify';
import { type LogsRequest, glanceOf, takeRailwayRequest } from '@/lib/railway';
import { timeAgo } from '@/lib/time';

import { Metric, Sparkline } from './DockerMonitor';
import { PLATE } from './Plates';
import { type Positions, RailwayCanvas } from './railway/RailwayCanvas';
import { RailwayPanel } from './railway/RailwayPanel';
import { Skeleton } from './Skeleton';
import { Tabs } from './Tabs';
import { Button, Select } from './ui';

const money = (n: number) => `$${n.toFixed(n < 10 ? 2 : 0)}`;
const gb = (n: number) => `${n < 10 ? n.toFixed(2) : n.toFixed(1)} GB`;

/** The project setting that keeps the nodes dragged by hand: `{ [environmentId]: { [nodeId]: [x, y] } }`. */
const POSITIONS_KEY = 'railway.canvas';
type AllPositions = Record<string, Positions>;

function allPositions(value: unknown): AllPositions {
  if (!value || typeof value !== 'object') return {};
  const out: AllPositions = {};
  for (const [env, nodes] of Object.entries(value)) {
    if (!nodes || typeof nodes !== 'object') continue;
    const kept: Positions = {};
    for (const [id, point] of Object.entries(nodes)) {
      if (Array.isArray(point) && typeof point[0] === 'number' && typeof point[1] === 'number') {
        kept[id] = [point[0], point[1]];
      }
    }
    out[env] = kept;
  }
  return out;
}

/**
 * A linked Railway project: an environment as a canvas of its services, databases and volumes, a service's
 * deployments and their logs in a side panel; what fails at a glance in the header; this month's usage and cost.
 */
export function RailwayView({ project }: { project: Project }) {
  const railwayId = project.railwayProjectId ?? null;
  const [cli, setCli] = useState<RailwayCliStatus | null>(null);
  const [overview, setOverview] = useState<RailwayOverview | null>(() =>
    railwayId ? peek<RailwayOverview>(`railway:${railwayId}`) : null,
  );
  const [error, setError] = useState<string | null>(null);
  // The Overview may have asked for a deployment's logs on its way here.
  const [request] = useState<LogsRequest | null>(takeRailwayRequest);
  const [picked, setPicked] = useState<string | null>(request?.environmentId ?? null);
  const [selected, setSelected] = useState<string | null>(request?.serviceId ?? null);
  const [openDeployment, setOpenDeployment] = useState<string | null>(request?.deploymentId ?? null);
  const [mode, setMode] = useState<'canvas' | 'usage'>('canvas');
  const [checks, setChecks] = useState(0);

  useEffect(() => {
    void api.railwayStatus().then(setCli, () => setCli('signedOut'));
  }, [checks]);
  useEffect(() => {
    if (!railwayId || cli !== 'ready') return;
    const load = () =>
      void api.railwayOverview(railwayId).then(
        (o) => {
          setError(null);
          setOverview(keep(`railway:${railwayId}`, o));
        },
        (e: unknown) => setError(errorMessage(e)),
      );
    load();
    // Deployments move: the statuses are read again while the tab is open and the window has focus.
    return foregroundInterval(load, 15_000);
  }, [railwayId, cli]);

  if (!railwayId) {
    return (
      <div className="grid h-full place-items-center overflow-y-auto p-8">
        <div className="flex w-full max-w-md flex-col items-center gap-2 text-center">
          <RailwayIcon className="size-6 text-faint" />
          <p className="font-medium">Link a Railway project</p>
          <p className="text-[13px] text-muted">
            See where {project.name} is deployed: its environments, services, deployments, usage and cost this month.
          </p>
          <div className="mt-3 w-full text-left">
            <RailwayLink project={project} variant="list" />
          </div>
        </div>
      </div>
    );
  }
  if (cli === 'notInstalled' || cli === 'signedOut') {
    return (
      <Empty
        title={cli === 'notInstalled' ? 'The Railway CLI is not installed' : 'The Railway CLI is signed out'}
        action={<Button onClick={() => setChecks((n) => n + 1)}>Check again</Button>}
      >
        <CliHelp status={cli} />
      </Empty>
    );
  }
  if (!overview) {
    if (error) {
      return (
        <Empty title="Could not read Railway" action={<Button onClick={() => setChecks((n) => n + 1)}>Retry</Button>}>
          {error}
        </Empty>
      );
    }
    return (
      <div className="flex flex-col gap-3 p-8">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-32" />
        <Skeleton className="h-48" />
      </div>
    );
  }
  const environment = overview.environments.find((e) => e.id === picked) ?? overview.environments[0];
  const glance = glanceOf(overview, environment?.id);
  const pick = (id: string) => {
    setPicked(id);
    setSelected(null);
    setOpenDeployment(null);
  };
  // A pull request's environment is named after the project: its own part is enough.
  const label = (name: string) => (name.startsWith(`${overview.name}-`) ? name.slice(overview.name.length + 1) : name);
  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <header className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
        <RailwayIcon className="size-4 text-faint" />
        <h2 className="font-medium">{overview.name}</h2>
        {glance.failing > 0 && (
          <span className="flex items-center gap-1.5 text-xs text-danger">
            <span className="size-1.5 rounded-full bg-danger" />
            <span className="num">{glance.failing}</span> failing
          </span>
        )}
        {glance.building > 0 && (
          <span className="flex items-center gap-1.5 text-xs text-warning">
            <span className="size-1.5 animate-pulse rounded-full bg-warning motion-reduce:animate-none" />
            <span className="num">{glance.building}</span> building
          </span>
        )}
        {glance.failing === 0 && glance.building === 0 && environment && environment.services.length > 0 && (
          <span className="text-xs text-faint">All services up</span>
        )}
        {glance.last && (
          <button
            type="button"
            onClick={() => {
              const last = glance.last;
              if (!last) return;
              setMode('canvas');
              setSelected(last.serviceId);
              setOpenDeployment(last.deploymentId);
            }}
            className="flex min-w-0 items-center gap-1 rounded-control px-1.5 py-0.5 text-xs text-muted hover:bg-hover hover:text-foreground"
          >
            <span className="truncate">
              Last failure: <span className="font-medium text-foreground">{glance.last.service}</span>
              {glance.last.at ? `, ${timeAgo(glance.last.at)}` : ''}
            </span>
            <CaretRightIcon className="size-3.5 shrink-0" />
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {overview.environments.length > 3 ? (
            <Select
              aria-label="Environment"
              className="h-7 max-w-52 border-border! bg-window px-2"
              value={environment?.id ?? ''}
              onChange={(e) => pick(e.target.value)}
            >
              {overview.environments.map((e) => (
                <option key={e.id} value={e.id}>
                  {label(e.name)}
                </option>
              ))}
            </Select>
          ) : (
            <Tabs
              label="Environments"
              value={environment?.id ?? ''}
              options={overview.environments.map((e) => ({ id: e.id, label: label(e.name) }))}
              onChange={pick}
            />
          )}
          <Tabs
            label="View"
            value={mode}
            options={[
              { id: 'canvas', label: 'Canvas' },
              { id: 'usage', label: 'Usage' },
            ]}
            onChange={setMode}
          />
        </div>
      </header>
      {error && <p className="px-4 pb-1 text-xs text-warning">Could not refresh: {error}</p>}
      {mode === 'canvas' && environment && (
        <EnvironmentCanvas
          key={environment.id}
          project={project}
          railwayId={railwayId}
          projectName={overview.name}
          environment={environment}
          selected={selected}
          onSelect={(id) => {
            setSelected(id);
            setOpenDeployment(null);
          }}
          openDeployment={openDeployment}
          onOpenDeployment={setOpenDeployment}
        />
      )}
      {mode === 'usage' && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-4xl p-6 pt-2">
            <UsageSection railwayId={railwayId} environmentId={environment?.id ?? null} />
          </div>
        </div>
      )}
    </div>
  );
}

/** The environment's canvas, and the panel of the node opened on it. */
function EnvironmentCanvas({
  project,
  railwayId,
  projectName,
  environment,
  selected,
  onSelect,
  openDeployment,
  onOpenDeployment,
}: {
  project: Project;
  railwayId: string;
  projectName: string;
  environment: {
    id: string;
    name: string;
    services: { id: string; status: string | null; deploymentId?: string | null }[];
  };
  selected: string | null;
  onSelect: (id: string | null) => void;
  openDeployment: string | null;
  onOpenDeployment: (id: string | null) => void;
}) {
  const cacheKey = `railway-canvas:${railwayId}:${environment.id}`;
  const [canvas, setCanvas] = useState<Canvas | null>(() => peek<Canvas>(cacheKey));
  const [error, setError] = useState<string | null>(null);
  // Dragged positions show at once; the project's setting follows behind.
  const saved = allPositions(project.settings?.[POSITIONS_KEY]);
  const [moved, setMoved] = useState<AllPositions | null>(null);
  const all = moved ?? saved;
  const positions = all[environment.id] ?? {};
  // The overview's statuses change before the canvas is read again: they are its cue.
  const pulse = environment.services.map((s) => `${s.id}:${s.status}:${s.deploymentId ?? ''}`).join(',');

  useEffect(() => {
    let gone = false;
    const load = () =>
      void api.railwayEnvironment(railwayId, environment.id).then(
        (c) => {
          if (gone) return;
          setError(null);
          setCanvas(keep(cacheKey, c));
        },
        (e: unknown) => !gone && setError(errorMessage(e)),
      );
    load();
    const stop = foregroundInterval(load, 15_000);
    return () => {
      gone = true;
      stop();
    };
  }, [railwayId, environment.id, cacheKey, pulse]);

  const save = (next: AllPositions) => {
    setMoved(next);
    void api
      .setProjectSetting(project.id, POSITIONS_KEY, Object.keys(next).length ? next : null)
      .catch((e: unknown) => {
        setMoved(null);
        notify.error('Couldn’t keep the canvas layout', e);
      });
  };

  if (!canvas) {
    return error ? (
      <p className="p-6 text-[13px] text-danger">{error}</p>
    ) : (
      <div className="flex flex-1 items-center justify-center gap-6 p-8">
        <Skeleton className="h-22 w-60 rounded-plate" />
        <Skeleton className="h-22 w-60 rounded-plate" />
        <Skeleton className="h-22 w-60 rounded-plate" />
      </div>
    );
  }
  const node = canvas.nodes.find((n) => n.id === selected && n.kind !== 'volume') ?? null;
  return (
    <div className="flex min-h-0 flex-1 gap-2 px-2 pb-2">
      <div className="relative min-w-0 flex-1">
        {canvas.nodes.length === 0 ? (
          <p className="grid h-full place-items-center text-[13px] text-muted">No service in this environment.</p>
        ) : (
          <RailwayCanvas
            canvas={canvas}
            positions={positions}
            selected={node?.id ?? null}
            onSelect={onSelect}
            onMove={(id, point) => save({ ...all, [environment.id]: { ...positions, [id]: point } })}
            onTidy={() => {
              const { [environment.id]: _gone, ...rest } = all;
              save(rest);
            }}
            fitKey={environment.id}
          />
        )}
        {error && (
          <p className="absolute top-2 left-1/2 -translate-x-1/2 rounded-control bg-panel px-2 py-1 text-xs text-warning shadow-[inset_0_0_0_1px_var(--color-border)]">
            Could not refresh: {error}
          </p>
        )}
      </div>
      {node && (
        <aside
          aria-label={node.name}
          className={`${PLATE} min-h-0 shrink-0 overflow-hidden transition-[width] duration-200 ease-out ${openDeployment ? 'w-[min(760px,62%)]' : 'w-[380px]'}`}
        >
          <RailwayPanel
            key={node.id}
            railwayId={railwayId}
            project={projectName}
            environment={environment}
            node={node}
            volumes={canvas.nodes.filter((n) => n.kind === 'volume' && n.serviceId === node.id)}
            openDeployment={openDeployment}
            onOpenDeployment={onOpenDeployment}
            onClose={() => onSelect(null)}
          />
        </aside>
      )}
    </div>
  );
}

/** This month's usage of the environment, and the cost: Railway bills the whole project, so the totals are its. */
function UsageSection({ railwayId, environmentId }: { railwayId: string; environmentId: string | null }) {
  const key = `railway-usage:${railwayId}:${environmentId}`;
  const [usage, setUsage] = useState<RailwayUsage | null>(() => peek<RailwayUsage>(key));
  const [failed, setFailed] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    void api.railwayUsage(railwayId, environmentId).then(
      (u) => {
        setFailed(false);
        setUsage(keep(key, u));
      },
      () => setFailed(true),
    );
  }, [railwayId, environmentId, key]);

  if (!usage) {
    return failed ? (
      <p className="text-[13px] text-muted">Usage is not available for this project.</p>
    ) : (
      <Skeleton className="h-40" />
    );
  }
  const total = (kind: string) => usage.totals.find((t) => t.kind === kind);
  const spent = usage.totals.reduce((sum, t) => sum + t.cost, 0);
  const estimated = usage.totals.every((t) => t.estimatedCost === null)
    ? null
    : usage.totals.reduce((sum, t) => sum + (t.estimatedCost ?? t.cost), 0);
  const at = (values: number[]) => values[hover ?? values.length - 1] ?? 0;
  const month = new Date(usage.since).toLocaleDateString(undefined, { month: 'long' });
  return (
    <section aria-label="Usage" className="flex flex-col gap-3">
      <div className="flex items-baseline gap-2">
        <h3 className="font-medium">Usage in {month}</h3>
        <span className="text-xs text-faint">per day, this environment</span>
      </div>
      <div className="grid grid-cols-2 gap-2.5 @max-lg:grid-cols-1">
        <Metric
          icon={CpuIcon}
          label="CPU"
          value={`${at(usage.cpu).toFixed(2)} vCPU`}
          detail={detail(total('cpu')?.cost)}
        >
          <Sparkline series={[usage.cpu]} hover={hover} onHover={setHover} />
        </Metric>
        <Metric icon={MemoryIcon} label="Memory" value={gb(at(usage.memory))} detail={detail(total('memory')?.cost)}>
          <Sparkline series={[usage.memory]} hover={hover} onHover={setHover} />
        </Metric>
        <Metric
          icon={ArrowsDownUpIcon}
          label="Network"
          value={`${gb(at(usage.networkTx))} out`}
          detail={`${detail(total('network')?.cost)} · dashed: ${gb(at(usage.networkRx))} in`}
        >
          <Sparkline series={[usage.networkTx, usage.networkRx]} hover={hover} onHover={setHover} />
        </Metric>
        <Metric icon={CurrencyDollarIcon} label="Cost" value={money(at(usage.cost))} detail="Estimated per day">
          <Sparkline series={[usage.cost]} hover={hover} onHover={setHover} />
        </Metric>
      </div>
      <div className="flex items-center gap-3 rounded-lg border border-border px-4 py-3">
        <PulseIcon className="size-4 text-faint" />
        <div className="flex flex-col">
          <span className="text-[13px] text-muted">Whole project, so far</span>
          <span className="text-lg font-medium tabular-nums">{money(spent)}</span>
        </div>
        {estimated !== null && (
          <div className="ml-auto flex flex-col items-end">
            <span className="text-[13px] text-muted">Estimated at the end of the month</span>
            <span className="text-lg font-medium tabular-nums">{money(estimated)}</span>
          </div>
        )}
      </div>
      <p className="text-xs text-faint">Costs are computed from the usage at Railway's published prices.</p>
    </section>
  );
}

const detail = (cost: number | undefined) => (cost === undefined ? '' : `${money(cost)} so far`);

function Empty({ title, action, children }: { title: string; action: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid h-full place-items-center p-8">
      <div className="flex max-w-sm flex-col items-center gap-2 text-center">
        <RailwayIcon className="size-6 text-faint" />
        <p className="font-medium">{title}</p>
        <p className="text-[13px] text-muted">{children}</p>
        {action}
      </div>
    </div>
  );
}

/** What to run in a terminal to install or sign in to the Railway CLI. */
function CliHelp({ status }: { status: 'notInstalled' | 'signedOut' }) {
  const code = (text: string) => <code className="font-mono text-xs">{text}</code>;
  return status === 'notInstalled' ? (
    <>
      AVA reads Railway through its CLI and stores no token. Run {code('brew install railway')}, then{' '}
      {code('railway login')} in a terminal.
    </>
  ) : (
    <>AVA reads Railway through its CLI and stores no token. Run {code('railway login')} in a terminal.</>
  );
}

/**
 * Links a project to one of the Railway projects of the CLI's account, or unlinks it: a list in the Railway tab's empty
 * state, a select in the project's settings. Says how to install or sign in to the CLI first when needed.
 */
export function RailwayLink({ project, variant }: { project: Project; variant: 'list' | 'select' }) {
  const [cli, setCli] = useState<RailwayCliStatus | null>(null);
  const [projects, setProjects] = useState<RailwayProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checks, setChecks] = useState(0);
  useEffect(() => {
    setCli(null);
    void api.railwayStatus().then(
      (status) => {
        setCli(status);
        if (status !== 'ready') return;
        setError(null);
        void api.railwayProjects().then(setProjects, (e: unknown) => setError(errorMessage(e)));
      },
      () => setCli('signedOut'),
    );
  }, [checks]);
  const linked = project.railwayProjectId ?? '';
  const link = (id: string | null) =>
    void api.setRailwayProject(project.id, id).catch((e: unknown) => setError(errorMessage(e)));
  const again = (
    <Button disabled={cli === null} onClick={() => setChecks((n) => n + 1)}>
      Check again
    </Button>
  );

  if (cli === 'notInstalled' || cli === 'signedOut') {
    return (
      <div className={`flex items-center gap-3 ${variant === 'list' ? 'flex-col text-center' : ''}`}>
        <p className="flex-1 text-[13px] text-muted">
          <CliHelp status={cli} />
        </p>
        {again}
      </div>
    );
  }

  if (variant === 'select') {
    return (
      <div className="flex flex-col items-end gap-1">
        <Select
          aria-label="Railway project"
          disabled={cli === null || projects === null}
          className="h-8 max-w-60 border-border! bg-window px-2.5"
          value={linked}
          onChange={(e) => link(e.target.value || null)}
        >
          <option value="">{cli === null || projects === null ? 'Loading…' : 'Not linked'}</option>
          {linked && !projects?.some((p) => p.id === linked) && <option value={linked}>{linked}</option>}
          {projects?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {projects === null ? (
        <Skeleton className="h-32" />
      ) : (
        <ul aria-label="Railway projects" className="rounded-lg border border-border">
          {projects.length === 0 && (
            <li className="px-4 py-5 text-center text-[13px] text-muted">Your Railway account has no project yet.</li>
          )}
          {projects.map((p) => (
            <li key={p.id} className="flex h-11 items-center gap-3 border-b border-border px-4 last:border-b-0">
              <RailwayIcon className="size-4 shrink-0 text-faint" />
              <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
              <Button onClick={() => link(p.id)}>
                <LinkSimpleHorizontalIcon className="size-3.5" />
                Link
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-[13px] text-danger">{error}</p>}
      <p className="text-center text-xs text-faint">
        Your Railway projects, from every workspace.{' '}
        <button
          type="button"
          onClick={() => openExternal('https://railway.com/new')}
          className="text-muted hover:text-foreground hover:underline"
        >
          New project on Railway
        </button>
      </p>
    </div>
  );
}
