import {
  ArrowSquareOutIcon,
  DatabaseIcon,
  GlobeIcon,
  PackageIcon,
  SquaresFourIcon,
  TreeStructureIcon,
} from '@getnothing/icons';
import { useState } from 'react';

import { type Project, api } from '@/lib/api';
import { CloudflareIcon } from '@/lib/brandIcons';
import {
  CLOUDFLARE_CHANGED,
  type CloudflareZone,
  type CloudflareZones,
  useCloudflareConnected,
} from '@/lib/cloudflare';
import { openExternal } from '@/lib/externalLinks';
import { OPEN_PROJECT_INTEGRATIONS } from '@/lib/integrations';
import { notify } from '@/lib/notify';

import { PLATE_ROWS, ROW } from '../Plates';
import { Skeleton } from '../Skeleton';
import { type TabOption, Tabs } from '../Tabs';
import { Button, IconButton, Select } from '../ui';
import { DeploymentsSection } from './Deployments';
import { DnsSection } from './Dns';
import { OverviewSection } from './Overview';
import { Empty, StateDot, useLoaded } from './parts';
import { R2Section } from './R2';

type Section = 'overview' | 'dns' | 'r2' | 'workers';

const SECTIONS: TabOption<Section>[] = [
  { id: 'overview', label: 'Overview', icon: SquaresFourIcon },
  { id: 'dns', label: 'DNS', icon: TreeStructureIcon },
  { id: 'r2', label: 'R2', icon: DatabaseIcon },
  { id: 'workers', label: 'Workers & Pages', icon: PackageIcon },
];
const SECTION_KEY = 'ava.cloudflare.section';

/** The permissions the token needs, for the empty state. */
const PERMISSIONS = [
  ['Zone › Zone', 'Read'],
  ['Zone › Zone Settings', 'Edit'],
  ['Zone › DNS', 'Edit'],
  ['Zone › Cache Purge', 'Purge'],
  ['Zone › Analytics', 'Read'],
  ['Account › Workers R2 Storage', 'Edit'],
  ['Account › Workers Scripts, Cloudflare Pages', 'Read'],
] as const;

export function zoneTone(status: string): 'good' | 'busy' | 'bad' | 'idle' {
  if (status === 'active') return 'good';
  if (status === 'pending' || status === 'initializing') return 'busy';
  if (status === 'moved' || status === 'deleted') return 'bad';
  return 'idle';
}

/**
 * The project's Cloudflare: its zone (matched from the website or picked), and the zone's overview, DNS, the account's
 * R2 buckets, and the Workers and Pages it serves. The token is the project's Cloudflare integration.
 */
export function CloudflareView({ project }: { project: Project }) {
  const connected = useCloudflareConnected(project);
  if (connected === false) return <Connect />;
  if (connected === null) return <Loading />;
  return <Zones project={project} />;
}

function Loading() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 p-6">
      <Skeleton className="h-8 w-72" />
      <Skeleton className="h-32" />
      <Skeleton className="h-48" />
    </div>
  );
}

/** No token: where to make one, with which permissions, and where to paste it. */
function Connect() {
  return (
    <Empty
      title="Connect Cloudflare"
      action={
        <>
          <Button onClick={() => openExternal('https://dash.cloudflare.com/profile/api-tokens')}>
            Create a token
            <ArrowSquareOutIcon />
          </Button>
          <Button variant="primary" onClick={() => window.dispatchEvent(new Event(OPEN_PROJECT_INTEGRATIONS))}>
            Add it in Integrations
          </Button>
          <Button variant="ghost" onClick={() => window.dispatchEvent(new Event(CLOUDFLARE_CHANGED))}>
            Check again
          </Button>
        </>
      }
    >
      <p>
        See the project's domain, DNS records, R2 buckets, Workers and Pages. Create an API token, then paste it in this
        project's (or every project's) Cloudflare integration. AVA keeps it in ~/.ava/config.json only.
      </p>
      <ul className="mt-3 rounded-plate bg-panel px-3.5 py-1 text-left shadow-[inset_0_0_0_1px_var(--color-border)]">
        {PERMISSIONS.map(([what, level]) => (
          <li key={what} className="flex h-8 items-center gap-3 border-b border-border text-xs last:border-b-0">
            <span className="flex-1 text-muted">{what}</span>
            <span className="font-medium text-foreground">{level}</span>
          </li>
        ))}
      </ul>
    </Empty>
  );
}

function Zones({ project }: { project: Project }) {
  const zones = useLoaded(`cloudflare-zones:${project.id}`, () => api.cloudflareZones(project.id));
  const [section, setSectionState] = useState<Section>(() => {
    const saved = localStorage.getItem(SECTION_KEY);
    return SECTIONS.find((s) => s.id === saved)?.id ?? 'overview';
  });
  const setSection = (next: Section) => {
    localStorage.setItem(SECTION_KEY, next);
    setSectionState(next);
  };
  const pick = (zoneId: string | null) => {
    const before = zones.value;
    zones.set((z) => ({ ...z, zoneId: zoneId ?? z.zoneId, matched: false }));
    api.setCloudflareZone(project.id, zoneId).then(zones.reload, (e: unknown) => {
      if (before) zones.set(() => before);
      notify.error('Could not keep the zone', e);
    });
  };

  if (!zones.value) {
    if (zones.error) {
      return (
        <Empty title="Could not read Cloudflare" action={<Button onClick={zones.reload}>Retry</Button>}>
          {zones.error}
        </Empty>
      );
    }
    return <Loading />;
  }
  const zone = zones.value.zones.find((z) => z.id === zones.value?.zoneId);
  if (!zone) return <PickZone list={zones.value} onPick={pick} website={project.website} />;
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-5 overflow-y-auto p-6">
      <header className="flex flex-wrap items-center gap-3">
        <CloudflareIcon className="size-4 text-faint" />
        <h2 className="text-[15px] font-semibold">{zone.name}</h2>
        <StateDot tone={zoneTone(zone.status)} label={zone.status} />
        {zones.value.matched && <span className="text-xs text-faint">Matched from the website</span>}
        <div className="ml-auto flex items-center gap-1">
          <Select aria-label="Zone" className="max-w-56" value={zone.id} onChange={(e) => pick(e.target.value || null)}>
            {zones.value.zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
              </option>
            ))}
          </Select>
          <IconButton
            label="Open in Cloudflare"
            onClick={() => openExternal(`https://dash.cloudflare.com/${zone.accountId}/${zone.name}`)}
          >
            <ArrowSquareOutIcon />
          </IconButton>
        </div>
      </header>
      {zones.error && <p className="text-xs text-warning">Could not refresh: {zones.error}</p>}
      <Tabs label="Cloudflare" value={section} options={SECTIONS} onChange={setSection} className="self-start" />
      {section === 'overview' && <OverviewSection projectId={project.id} zone={zone} />}
      {section === 'dns' && <DnsSection projectId={project.id} zone={zone} />}
      {section === 'r2' && <R2Section projectId={project.id} accountId={zone.accountId} />}
      {section === 'workers' && <DeploymentsSection projectId={project.id} zone={zone} />}
    </div>
  );
}

/** No zone found for the project: the account's zones, to pick the project's. */
function PickZone({
  list,
  onPick,
  website,
}: {
  list: CloudflareZones;
  onPick: (zoneId: string) => void;
  website: string | null;
}) {
  return (
    <Empty
      title="Pick the project's zone"
      action={
        list.zones.length === 0 ? (
          <Button onClick={() => openExternal('https://dash.cloudflare.com/?to=/:account/add-site')}>
            Add a site on Cloudflare
            <ArrowSquareOutIcon />
          </Button>
        ) : undefined
      }
    >
      <p>
        {website
          ? `None of the account's zones holds ${hostOf(website)}. Pick the one this project uses.`
          : 'The project has no website to match a zone from. Pick the one it uses.'}
      </p>
      {list.zones.length === 0 ? (
        <p className="mt-2">The token sees no zone.</p>
      ) : (
        <div className={`${PLATE_ROWS} mt-3 text-left`}>
          {list.zones.map((z: CloudflareZone) => (
            <div key={z.id} className={ROW}>
              <GlobeIcon className="size-4 shrink-0 text-faint" />
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">{z.name}</span>
              <span className="text-xs text-faint">{z.plan}</span>
              <Button onClick={() => onPick(z.id)}>Use</Button>
            </div>
          ))}
        </div>
      )}
    </Empty>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
