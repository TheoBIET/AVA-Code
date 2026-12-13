import {
  ArrowCounterClockwiseIcon,
  ArrowSquareOutIcon,
  ArrowUUpLeftIcon,
  ArrowsClockwiseIcon,
  ArrowsDownUpIcon,
  CpuIcon,
  DotsThreeIcon,
  FileTextIcon,
  HardDriveIcon,
  MemoryIcon,
  XIcon,
} from '@getnothing/icons';
import { type MouseEvent as ReactMouseEvent, useEffect, useState } from 'react';

import {
  type RailwayAction,
  type RailwayDeployment,
  type RailwayNode,
  type RailwayServiceMetrics,
  api,
  errorMessage,
} from '@/lib/api';
import { openExternal } from '@/lib/externalLinks';
import { notify } from '@/lib/notify';
import { duration, isFailure, statusOf } from '@/lib/railway';
import { timeAgo } from '@/lib/time';

import { Sparkline } from '../DockerMonitor';
import { type MenuItem, useOverlay } from '../Overlay';
import { Skeleton } from '../Skeleton';
import { Button, IconButton } from '../ui';
import { NodeIcon, size } from './RailwayCanvas';
import { RailwayLogs } from './RailwayLogs';

/** What the panel read last, by environment and service: reopening a node paints at once, then refreshes. */
const deploymentsSeen = new Map<string, { deployments: RailwayDeployment[]; next: string | null }>();
const metricsSeen = new Map<string, RailwayServiceMetrics>();

const ACTIONS: Record<RailwayAction, { label: string; title: string; body: string; done: string }> = {
  redeploy: {
    label: 'Redeploy…',
    title: 'Redeploy this deployment?',
    body: 'Railway builds the same commit again and replaces what runs now once it is up.',
    done: 'Redeploying',
  },
  restart: {
    label: 'Restart…',
    title: 'Restart this deployment?',
    body: 'Railway stops its containers and starts them again, without a new build.',
    done: 'Restarting',
  },
  rollback: {
    label: 'Roll back to this deployment…',
    title: 'Roll back to this deployment?',
    body: 'Railway deploys this older build again, with the variables it had, in place of what runs now.',
    done: 'Rolling back',
  },
};

/** A service or database of the canvas: its deployments and their logs, its variables, domains, volume and metrics. */
export function RailwayPanel({
  railwayId,
  project,
  environment,
  node,
  volumes,
  openDeployment,
  onOpenDeployment,
  onClose,
}: {
  railwayId: string;
  project: string;
  environment: { id: string; name: string };
  node: RailwayNode;
  volumes: RailwayNode[];
  /** The deployment whose logs are open. */
  openDeployment: string | null;
  onOpenDeployment: (id: string | null) => void;
  onClose: () => void;
}) {
  const { openMenu, confirm } = useOverlay();
  const key = `${railwayId}:${environment.id}:${node.id}`;
  const [page, setPage] = useState(() => deploymentsSeen.get(key) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [metrics, setMetrics] = useState<RailwayServiceMetrics | null>(() => metricsSeen.get(key) ?? null);
  const [hover, setHover] = useState<number | null>(null);
  const [reloads, setReloads] = useState(0);

  // Read again when the canvas sees a new latest deployment or status.
  useEffect(() => {
    let gone = false;
    setPage(deploymentsSeen.get(key) ?? null);
    setError(null);
    void api.railwayDeployments(railwayId, environment.id, node.id, null).then(
      (next) => {
        if (gone) return;
        deploymentsSeen.set(key, next);
        setPage(next);
      },
      (e: unknown) => !gone && setError(errorMessage(e)),
    );
    return () => {
      gone = true;
    };
  }, [railwayId, environment.id, node.id, node.deploymentId, node.status, key, reloads]);

  useEffect(() => {
    let gone = false;
    setMetrics(metricsSeen.get(key) ?? null);
    void api.railwayServiceMetrics(railwayId, environment.id, node.id).then(
      (m) => {
        if (gone) return;
        metricsSeen.set(key, m);
        setMetrics(m);
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [railwayId, environment.id, node.id, key]);

  const loadMore = () => {
    if (!page?.next) return;
    setMore(true);
    void api
      .railwayDeployments(railwayId, environment.id, node.id, page.next)
      .then(
        (next) => {
          const merged = { deployments: [...page.deployments, ...next.deployments], next: next.next };
          deploymentsSeen.set(key, merged);
          setPage(merged);
        },
        (e: unknown) => notify.error('Couldn’t read more deployments', e),
      )
      .finally(() => setMore(false));
  };

  const act = async (deployment: RailwayDeployment, action: RailwayAction) => {
    const words = ACTIONS[action];
    if (!(await confirm({ title: words.title, body: words.body, confirmLabel: words.label.replace(/…$/, '') }))) return;
    try {
      await api.railwayDeploymentAction(railwayId, deployment.id, action);
      notify.success(`${words.done} ${node.name}`, `In ${environment.name}. The canvas follows it.`);
      setReloads((n) => n + 1);
    } catch (e) {
      notify.error(`Couldn’t ${action === 'rollback' ? 'roll back' : action} ${node.name}`, e);
    }
  };

  const menu = (event: ReactMouseEvent, deployment: RailwayDeployment, index: number) => {
    const items: MenuItem[] = [
      { label: 'Build and deploy logs', icon: FileTextIcon, onSelect: () => onOpenDeployment(deployment.id) },
      'separator',
      {
        label: ACTIONS.redeploy.label,
        icon: ArrowsClockwiseIcon,
        disabled: !deployment.canRedeploy,
        onSelect: () => void act(deployment, 'redeploy'),
      },
    ];
    // Restart is for what runs; roll back is for an older build that worked.
    if (deployment.status === 'SUCCESS' || deployment.status === 'CRASHED' || deployment.status === 'SLEEPING') {
      items.push({
        label: ACTIONS.restart.label,
        icon: ArrowCounterClockwiseIcon,
        onSelect: () => void act(deployment, 'restart'),
      });
    }
    if (index > 0) {
      items.push({
        label: ACTIONS.rollback.label,
        icon: ArrowUUpLeftIcon,
        disabled: !deployment.canRollback,
        onSelect: () => void act(deployment, 'rollback'),
      });
    }
    openMenu(event, items);
  };

  const open = page?.deployments.find((d) => d.id === openDeployment) ?? null;
  if (open) {
    return (
      <RailwayLogs
        key={open.id}
        railwayId={railwayId}
        project={project}
        environment={environment.name}
        service={node.name}
        deployment={open}
        latest={page?.deployments.find((d) => d.status === 'SUCCESS')?.id === open.id}
        onBack={() => onOpenDeployment(null)}
      />
    );
  }

  const status = statusOf(node.status);
  const at = (values: number[]) => values[hover ?? values.length - 1] ?? 0;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <header className="flex items-start gap-3 px-4 pt-4 pb-3">
        <NodeIcon node={node} className="size-8" />
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="truncate text-[15px] font-semibold">{node.name}</h3>
          <span className="flex items-center gap-1.5 text-xs">
            <span className={`size-1.5 rounded-full ${status.dot}`} />
            <span className={status.tone === 'success' ? 'text-muted' : status.text}>{status.label}</span>
            {node.deployedAt && <span className="text-faint">· {timeAgo(node.deployedAt)}</span>}
          </span>
        </div>
        <IconButton label="Close" size="sm" onClick={onClose}>
          <XIcon />
        </IconButton>
      </header>

      {(node.domains.length > 0 || node.repo || node.image) && (
        <div className="flex flex-col gap-0.5 px-4 pb-3">
          {node.domains.map((domain) => (
            <button
              key={domain}
              type="button"
              onClick={() => openExternal(`https://${domain}`)}
              className="flex min-w-0 items-center gap-1.5 text-left text-[13px] text-muted hover:text-foreground"
            >
              <span className="truncate">{domain}</span>
              <ArrowSquareOutIcon className="size-3 shrink-0" />
            </button>
          ))}
          {(node.repo ?? node.image) && (
            <span className="truncate font-mono text-[11px] text-faint">{node.repo ?? node.image}</span>
          )}
        </div>
      )}

      {metrics && (metrics.cpu.length > 1 || metrics.memory.length > 1) && (
        <section aria-label="Last 24 hours" className="grid grid-cols-3 gap-1.5 px-4 pb-4">
          <Small icon={CpuIcon} label="CPU" value={`${at(metrics.cpu).toFixed(2)} vCPU`}>
            <Sparkline series={[metrics.cpu]} hover={hover} onHover={setHover} height={28} />
          </Small>
          <Small icon={MemoryIcon} label="Memory" value={gbOrMb(at(metrics.memory))}>
            <Sparkline series={[metrics.memory]} hover={hover} onHover={setHover} height={28} fit />
          </Small>
          <Small icon={ArrowsDownUpIcon} label="Network out" value={gbOrMb(at(metrics.networkTx))}>
            <Sparkline series={[metrics.networkTx, metrics.networkRx]} hover={hover} onHover={setHover} height={28} />
          </Small>
        </section>
      )}

      <Section title="Deployments">
        {error && <p className="px-4 text-[13px] text-danger">{error}</p>}
        {!page && !error && (
          <div className="flex flex-col gap-1.5 px-4">
            <Skeleton className="h-11" />
            <Skeleton className="h-11" />
            <Skeleton className="h-11" />
          </div>
        )}
        {page && page.deployments.length === 0 && <p className="px-4 text-[13px] text-muted">No deployment yet.</p>}
        {page && page.deployments.length > 0 && (
          <ul className="flex flex-col px-2">
            {page.deployments.map((d, i) => (
              <DeploymentRow
                key={d.id}
                deployment={d}
                onOpen={() => onOpenDeployment(d.id)}
                onMenu={(e) => menu(e, d, i)}
              />
            ))}
          </ul>
        )}
        {page?.next && (
          <Button variant="ghost" className="mx-4 mt-1 self-start text-xs" disabled={more} onClick={loadMore}>
            {more ? 'Reading…' : 'More deployments'}
          </Button>
        )}
      </Section>

      {volumes.map((v) => (
        <Section key={v.id} title="Volume">
          <div className="flex flex-col gap-1.5 px-4">
            <span className="flex items-center gap-2 text-[13px]">
              <HardDriveIcon className="size-3.5 text-faint" />
              <span className="truncate font-mono text-xs">{v.volume?.mountPath}</span>
              <span className="ml-auto text-xs text-faint">{v.name}</span>
            </span>
            {v.volume?.usedMb !== null && v.volume?.usedMb !== undefined && (
              <span className="num text-xs text-muted">
                {size(v.volume.usedMb)} used{v.volume.sizeMb ? ` of ${size(v.volume.sizeMb)}` : ''}
                {v.volume.state && v.volume.state !== 'READY' ? ` · ${v.volume.state.toLowerCase()}` : ''}
              </span>
            )}
          </div>
        </Section>
      ))}

      <Section title="Variables" count={node.variables.length}>
        {node.variables.length === 0 ? (
          <p className="px-4 text-[13px] text-muted">None of its own.</p>
        ) : (
          <ul className="flex flex-wrap gap-1 px-4">
            {node.variables.map((name) => (
              <li key={name} className="rounded-chip bg-hover px-1.5 py-0.5 font-mono text-[11px] text-muted">
                {name}
              </li>
            ))}
          </ul>
        )}
        <p className="px-4 pt-1.5 text-[11px] text-faint">Names only: AVA never reads the values.</p>
      </Section>
    </div>
  );
}

/** A metric narrow enough for three abreast: its name over its value, then its chart. */
function Small({
  icon: Icon,
  label,
  value,
  children,
}: {
  icon: typeof CpuIcon;
  label: string;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-control bg-window/60 px-2 pt-1.5 pb-1">
      <span className="flex items-center gap-1 text-[11px] text-muted">
        <Icon className="size-3 shrink-0 text-faint" />
        <span className="truncate">{label}</span>
      </span>
      <span className="num truncate text-xs font-medium">{value}</span>
      {children}
    </div>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5 border-t border-border py-3">
      <h4 className="flex items-center gap-2 px-4 text-xs font-semibold text-muted">
        {title}
        {count !== undefined && <span className="num font-normal text-faint">{count}</span>}
      </h4>
      {children}
    </section>
  );
}

function DeploymentRow({
  deployment: d,
  onOpen,
  onMenu,
}: {
  deployment: RailwayDeployment;
  onOpen: () => void;
  onMenu: (event: ReactMouseEvent) => void;
}) {
  const status = statusOf(d.status);
  const failed = isFailure(d.status);
  const took = duration(d);
  return (
    <li className="group/deploy relative">
      <button
        type="button"
        onClick={onOpen}
        onContextMenu={(e) => {
          e.preventDefault();
          onMenu(e);
        }}
        className={`flex w-full flex-col gap-0.5 rounded-control px-2 py-1.5 pr-9 text-left transition-colors duration-[120ms] hover:bg-hover ${failed ? 'bg-danger/6' : ''}`}
      >
        <span className="flex w-full min-w-0 items-center gap-2">
          <span className={`size-2 shrink-0 rounded-full ${status.dot}`} />
          <span className={`shrink-0 text-xs font-medium ${status.tone === 'faint' ? 'text-faint' : status.text}`}>
            {status.label}
          </span>
          <span className={`min-w-0 truncate text-[13px] ${status.tone === 'faint' ? 'text-muted' : ''}`}>
            {d.commitMessage ?? (d.reason ? `${d.reason.charAt(0).toUpperCase()}${d.reason.slice(1)}` : 'Deployment')}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 pl-4 text-[11px] text-faint">
          {d.commitHash && <span className="font-mono">{d.commitHash.slice(0, 7)}</span>}
          {d.author && <span className="truncate">{d.author}</span>}
          <span className="shrink-0">· {timeAgo(d.createdAt)}</span>
          {took && <span className="num shrink-0">· {took}</span>}
        </span>
      </button>
      <IconButton
        label="Deployment actions"
        size="sm"
        className="absolute top-1.5 right-1.5 opacity-0 group-hover/deploy:opacity-100 focus-visible:opacity-100"
        onClick={onMenu}
      >
        <DotsThreeIcon />
      </IconButton>
    </li>
  );
}

const gbOrMb = (gb: number) => (gb < 1 ? `${Math.round(gb * 1000)} MB` : `${gb.toFixed(2)} GB`);
