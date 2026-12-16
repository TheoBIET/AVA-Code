import { ArrowSquareOutIcon, FilesIcon, GitBranchIcon, PackageIcon } from '@getnothing/icons';

import { api } from '@/lib/api';
import type { CloudflareWorker, CloudflareZone, PagesProject } from '@/lib/cloudflare';
import { openExternal } from '@/lib/externalLinks';
import { timeAgo } from '@/lib/time';

import { PLATE, PLATE_ROWS, ROW, SectionHead } from '../Plates';
import { SkeletonList } from '../Skeleton';
import { IconButton } from '../ui';
import { StateDot, useLoaded } from './parts';

const open = (url: string) => openExternal(url);

/** The last deployment of a Pages project, as a dot and a word. */
function pagesState(p: PagesProject): { tone: 'good' | 'busy' | 'bad' | 'idle'; label: string } {
  switch (p.status) {
    case 'success':
      return { tone: 'good', label: 'Deployed' };
    case 'active':
    case 'idle':
      return { tone: 'busy', label: p.stage === 'build' ? 'Building' : 'Deploying' };
    case 'failure':
      return { tone: 'bad', label: 'Failed' };
    case 'canceled':
      return { tone: 'idle', label: 'Canceled' };
    default:
      return { tone: 'idle', label: 'No deployment' };
  }
}

/** The account's Pages projects and the Workers serving the zone, read-only, each a click from the dashboard. */
export function DeploymentsSection({ projectId, zone }: { projectId: string; zone: CloudflareZone }) {
  const data = useLoaded(`cloudflare-workers:${zone.id}`, () =>
    api.cloudflareWorkers(projectId, zone.accountId, zone.id, zone.name),
  );
  if (!data.value) {
    return data.error ? (
      <p className={`${PLATE} px-4 py-3.5 text-[13px] text-muted`}>{data.error}</p>
    ) : (
      <SkeletonList label="Loading Workers and Pages" rows={4} />
    );
  }
  const { pages, workers } = data.value;
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Pages">
        <SectionHead title="Pages" count={pages.length} />
        <div className={PLATE_ROWS}>
          {pages.length === 0 && (
            <p className="px-4 py-3.5 text-[13px] text-muted">The account has no Pages project.</p>
          )}
          {pages.map((p) => (
            <PagesRow key={p.name} project={p} />
          ))}
        </div>
      </section>
      <section aria-label="Workers">
        <SectionHead title={`Workers on ${zone.name}`} count={workers.length} />
        <div className={PLATE_ROWS}>
          {workers.length === 0 && (
            <p className="px-4 py-3.5 text-[13px] text-muted">No Worker runs on this zone's routes or domains.</p>
          )}
          {workers.map((w) => (
            <WorkerRow key={w.name} worker={w} />
          ))}
        </div>
      </section>
    </div>
  );
}

function PagesRow({ project: p }: { project: PagesProject }) {
  const state = pagesState(p);
  return (
    <div className={`${ROW} group hover:bg-hover`}>
      <FilesIcon className="size-4 shrink-0 text-faint" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2">
          <span className="truncate font-medium">{p.name}</span>
          {!p.onZone && <span className="text-xs text-faint">other domain</span>}
        </span>
        {p.commit && <span className="truncate text-xs text-muted">{p.commit}</span>}
      </div>
      {p.branch && (
        <span className="flex shrink-0 items-center gap-1 font-mono text-xs text-muted">
          <GitBranchIcon className="size-3" />
          {p.branch}
        </span>
      )}
      <span className="w-28">
        <StateDot tone={state.tone} label={state.label} />
      </span>
      <span className="w-24 text-right text-xs text-faint">{p.deployedAt ? timeAgo(p.deployedAt) : ''}</span>
      {p.url ? (
        <button
          type="button"
          onClick={() => p.url && open(p.url)}
          className="w-40 truncate text-right text-[13px] text-muted hover:text-foreground"
        >
          {p.url.replace(/^https?:\/\//, '')}
        </button>
      ) : (
        <span className="w-40" />
      )}
      <IconButton size="sm" label="Open in Cloudflare" onClick={() => open(p.dashboard)}>
        <ArrowSquareOutIcon />
      </IconButton>
    </div>
  );
}

function WorkerRow({ worker: w }: { worker: CloudflareWorker }) {
  return (
    <div className={`${ROW} hover:bg-hover`}>
      <PackageIcon className="size-4 shrink-0 text-faint" />
      <span className="w-40 shrink-0 truncate font-medium">{w.name}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted" title={w.routes.join('\n')}>
        {w.routes.join(', ')}
      </span>
      <span className="shrink-0 text-right text-xs whitespace-nowrap text-faint">
        {w.modifiedAt ? `Changed ${timeAgo(w.modifiedAt)}` : ''}
      </span>
      <IconButton size="sm" label="Open in Cloudflare" onClick={() => open(w.dashboard)}>
        <ArrowSquareOutIcon />
      </IconButton>
    </div>
  );
}
