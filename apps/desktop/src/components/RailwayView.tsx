import { openUrl } from '@tauri-apps/plugin-opener';
import { Activity, ArrowDownUp, Cpu, DollarSign, ExternalLink, Link2, MemoryStick } from 'lucide-react';
import { useEffect, useState } from 'react';

import {
  type Project,
  type RailwayCliStatus,
  type RailwayOverview,
  type RailwayProject,
  type RailwayService,
  type RailwayUsage,
  api,
  errorMessage,
} from '@/lib/api';
import { RailwayIcon } from '@/lib/brandIcons';
import { keep, peek } from '@/lib/cache';
import { timeAgo } from '@/lib/time';

import { Metric, Sparkline } from './DockerMonitor';
import { Skeleton } from './Skeleton';
import { Tabs } from './Tabs';
import { Button, Select } from './ui';

const money = (n: number) => `$${n.toFixed(n < 10 ? 2 : 0)}`;
const gb = (n: number) => `${n < 10 ? n.toFixed(2) : n.toFixed(1)} GB`;

/** The words and colour of a deployment status; Railway's own names, lower-cased. */
function statusOf(status: string | null): { label: string; dot: string } {
  switch (status) {
    case 'SUCCESS':
      return { label: 'Deployed', dot: 'bg-success shadow-[0_0_0_3px] shadow-success/20' };
    case 'DEPLOYING':
    case 'BUILDING':
    case 'INITIALIZING':
    case 'QUEUED':
    case 'WAITING':
      return { label: status === 'BUILDING' ? 'Building' : 'Deploying', dot: 'bg-warning animate-pulse' };
    case 'FAILED':
    case 'CRASHED':
      return { label: status === 'FAILED' ? 'Failed' : 'Crashed', dot: 'bg-danger/70' };
    case 'SLEEPING':
      return { label: 'Sleeping', dot: 'bg-faint' };
    case 'REMOVED':
    case 'REMOVING':
      return { label: 'Removed', dot: 'bg-faint' };
    default:
      return { label: status ? status.toLowerCase() : 'Not deployed', dot: 'bg-faint' };
  }
}

/** A linked Railway project: its environments and services, and what it used and cost this month. */
export function RailwayView({ project }: { project: Project }) {
  const railwayId = project.railwayProjectId ?? null;
  const [cli, setCli] = useState<RailwayCliStatus | null>(null);
  const [overview, setOverview] = useState<RailwayOverview | null>(() =>
    railwayId ? peek<RailwayOverview>(`railway:${railwayId}`) : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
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
    const timer = window.setInterval(() => document.hasFocus() && load(), 15_000);
    return () => window.clearInterval(timer);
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
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-4xl flex-col gap-6 overflow-y-auto p-6">
      <header className="flex items-center gap-3">
        <RailwayIcon className="size-4 text-faint" />
        <h2 className="font-medium">{overview.name}</h2>
        <Tabs
          label="Environments"
          value={environment?.id ?? ''}
          options={overview.environments.map((e) => ({ id: e.id, label: e.name }))}
          onChange={setPicked}
          compact
          className="ml-auto"
        />
      </header>
      {error && <p className="text-xs text-warning">Could not refresh: {error}</p>}
      {environment && environment.services.length > 0 ? (
        <section aria-label="Services" className="rounded-lg border border-border">
          {environment.services.map((s) => (
            <ServiceRow key={s.id} service={s} />
          ))}
        </section>
      ) : (
        <p className="text-[13px] text-muted">No service in this environment.</p>
      )}
      {railwayId && <UsageSection railwayId={railwayId} environmentId={environment?.id ?? null} />}
    </div>
  );
}

function ServiceRow({ service: s }: { service: RailwayService }) {
  const status = statusOf(s.status);
  return (
    <div className="flex min-h-11 items-center gap-3 border-b border-border px-4 py-2 last:border-b-0">
      <span className={`size-2 shrink-0 rounded-full ${status.dot}`} />
      <span className="font-medium">{s.name}</span>
      <span className="text-[13px] text-muted">{status.label}</span>
      {s.url && (
        <button
          type="button"
          onClick={() => s.url && void openUrl(s.url)}
          className="flex min-w-0 items-center gap-1 truncate text-[13px] text-muted transition-colors duration-100 hover:text-foreground"
        >
          <span className="truncate">{s.url.replace(/^https?:\/\//, '')}</span>
          <ExternalLink className="size-3 shrink-0" />
        </button>
      )}
      <span className="ml-auto shrink-0 text-xs text-faint tabular-nums">
        {s.deployedAt ? `Deployed ${timeAgo(s.deployedAt)}` : ''}
      </span>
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
        <Metric icon={Cpu} label="CPU" value={`${at(usage.cpu).toFixed(2)} vCPU`} detail={detail(total('cpu')?.cost)}>
          <Sparkline series={[usage.cpu]} hover={hover} onHover={setHover} />
        </Metric>
        <Metric icon={MemoryStick} label="Memory" value={gb(at(usage.memory))} detail={detail(total('memory')?.cost)}>
          <Sparkline series={[usage.memory]} hover={hover} onHover={setHover} />
        </Metric>
        <Metric
          icon={ArrowDownUp}
          label="Network"
          value={`${gb(at(usage.networkTx))} out`}
          detail={`${detail(total('network')?.cost)} · dashed: ${gb(at(usage.networkRx))} in`}
        >
          <Sparkline series={[usage.networkTx, usage.networkRx]} hover={hover} onHover={setHover} />
        </Metric>
        <Metric icon={DollarSign} label="Cost" value={money(at(usage.cost))} detail="Estimated per day">
          <Sparkline series={[usage.cost]} hover={hover} onHover={setHover} />
        </Metric>
      </div>
      <div className="flex items-center gap-3 rounded-lg border border-border px-4 py-3">
        <Activity className="size-4 text-faint" />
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
                <Link2 className="size-3.5" />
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
          onClick={() => void openUrl('https://railway.com/new').catch(() => {})}
          className="text-muted hover:text-foreground hover:underline"
        >
          New project on Railway
        </button>
      </p>
    </div>
  );
}
