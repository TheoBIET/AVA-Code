import { CaretRightIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { type Project, type RailwayOverview, api } from '@/lib/api';
import { RailwayIcon } from '@/lib/brandIcons';
import { keep, peek } from '@/lib/cache';
import { glanceOf, requestRailwayLogs } from '@/lib/railway';
import { timeAgo } from '@/lib/time';

import { PLATE } from '../Plates';

/**
 * The Overview's Railway plate, for a linked project: how many services fail or build across its environments, and
 * the last failure, whose build logs it opens in the Railway tab. Shares the tab's cached answer.
 */
export function RailwayPlate({ project, onOpen }: { project: Project; onOpen: () => void }) {
  const railwayId = project.railwayProjectId ?? null;
  const key = `railway:${railwayId}`;
  const [overview, setOverview] = useState<RailwayOverview | null>(() => (railwayId ? peek(key) : null));
  useEffect(() => {
    if (!railwayId) return;
    let gone = false;
    void api.railwayOverview(railwayId).then(
      (o) => !gone && setOverview(keep(key, o)),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [railwayId, key]);
  if (!railwayId || !overview) return null;

  const glance = glanceOf(overview);
  const services = overview.environments.reduce((n, e) => n + e.services.length, 0);
  const last = glance.last;
  return (
    <section aria-label="Railway" className={`${PLATE} flex flex-col gap-2 px-4 py-3.5`}>
      <button type="button" onClick={onOpen} className="group/railway flex w-full items-center gap-2 text-left">
        <RailwayIcon className="size-4 shrink-0 text-muted" />
        <span className="font-semibold">Railway</span>
        <span className="truncate text-faint">{overview.name}</span>
        <CaretRightIcon className="ml-auto size-3.5 shrink-0 text-faint transition-transform duration-150 group-hover/railway:translate-x-0.5" />
      </button>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {glance.failing > 0 && (
          <span className="flex items-center gap-1.5 text-danger">
            <span className="size-1.5 rounded-full bg-danger" />
            <span className="num">{glance.failing}</span> failing
          </span>
        )}
        {glance.building > 0 && (
          <span className="flex items-center gap-1.5 text-warning">
            <span className="size-1.5 animate-pulse rounded-full bg-warning motion-reduce:animate-none" />
            <span className="num">{glance.building}</span> building
          </span>
        )}
        {glance.failing === 0 && glance.building === 0 && (
          <span className="flex items-center gap-1.5 text-muted">
            <span className="size-1.5 rounded-full bg-success" />
            All <span className="num">{services}</span> services up
          </span>
        )}
        <span className="text-faint">
          in <span className="num">{overview.environments.length}</span>{' '}
          {overview.environments.length === 1 ? 'environment' : 'environments'}
        </span>
      </span>
      {last && (
        <button
          type="button"
          onClick={() => {
            requestRailwayLogs({
              environmentId: last.environmentId,
              serviceId: last.serviceId,
              deploymentId: last.deploymentId,
            });
            onOpen();
          }}
          className="-mx-2 flex items-center gap-2 rounded-control px-2 py-1 text-left text-xs transition-colors duration-[120ms] hover:bg-hover"
        >
          <span className="line-clamp-2 min-w-0 flex-1 text-muted">
            Last failure: <span className="font-medium text-foreground">{last.service}</span> in {last.environment}
            {last.at ? `, ${timeAgo(last.at)}` : ''}
          </span>
          <span className="shrink-0 text-accent-text">Logs</span>
        </button>
      )}
    </section>
  );
}
