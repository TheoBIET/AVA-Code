import { ArrowsDownUpIcon, GaugeIcon, PulseIcon, ShieldWarningIcon } from '@getnothing/icons';
import { useState } from 'react';

import { api } from '@/lib/api';
import {
  type CloudflarePoint,
  type CloudflareSsl,
  type CloudflareZone,
  type CloudflareZoneDetail,
  bytes,
  count,
} from '@/lib/cloudflare';
import { notify } from '@/lib/notify';

import { Metric, Sparkline } from '../DockerMonitor';
import { useOverlay } from '../Overlay';
import { PLATE, SectionHead } from '../Plates';
import { Toggle } from '../SettingsParts';
import { Skeleton } from '../Skeleton';
import { Tabs } from '../Tabs';
import { Button, Input, Select } from '../ui';
import { useLoaded } from './parts';

const SSL: { id: CloudflareSsl; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'flexible', label: 'Flexible' },
  { id: 'full', label: 'Full' },
  { id: 'strict', label: 'Full (strict)' },
];

type Range = '1' | '7';

const date = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/** The zone at a glance: its facts, its traffic, a few switches and the cache. */
export function OverviewSection({ projectId, zone }: { projectId: string; zone: CloudflareZone }) {
  const detail = useLoaded(`cloudflare-zone:${zone.id}`, () => api.cloudflareZone(projectId, zone.id));
  return (
    <div className="@container flex flex-col gap-6">
      <Facts zone={zone} detail={detail.value} />
      <Traffic projectId={projectId} zoneId={zone.id} />
      <Settings projectId={projectId} zoneId={zone.id} detail={detail} />
      <Cache projectId={projectId} zone={zone} />
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
      <span className="text-xs text-faint">{label}</span>
      <div className="min-w-0 truncate text-[13px]">{children}</div>
    </div>
  );
}

function Facts({ zone, detail }: { zone: CloudflareZone; detail: CloudflareZoneDetail | null }) {
  let registration = '—';
  if (detail?.expiresAt) {
    registration = `Until ${date(detail.expiresAt)}${detail.autoRenew ? ', renews itself' : ''}`;
  } else if (zone.originalRegistrar) {
    registration = `At ${zone.originalRegistrar}`;
  }
  return (
    <section
      aria-label="Zone"
      className={`${PLATE} grid grid-cols-3 divide-x divide-border @max-2xl:grid-cols-1 @max-2xl:divide-x-0`}
    >
      <Fact label="Plan">{zone.plan ?? '—'}</Fact>
      <Fact label="Name servers">
        {zone.nameServers.length === 0
          ? '—'
          : zone.nameServers.map((ns) => (
              <span key={ns} className="block truncate font-mono text-xs leading-[18px]">
                {ns}
              </span>
            ))}
      </Fact>
      <Fact label="Registration">{detail ? registration : '…'}</Fact>
    </section>
  );
}

function Traffic({ projectId, zoneId }: { projectId: string; zoneId: string }) {
  const [range, setRange] = useState<Range>('1');
  const points = useLoaded(`cloudflare-traffic:${zoneId}:${range}`, () =>
    api.cloudflareAnalytics(projectId, zoneId, Number(range)),
  );
  const [hover, setHover] = useState<number | null>(null);
  const list = points.value ?? [];
  const pick = (f: (p: CloudflarePoint) => number) => list.map(f);
  const sum = (f: (p: CloudflarePoint) => number) => list.reduce((n, p) => n + f(p), 0);
  const at = hover === null ? null : list[hover];
  const value = (f: (p: CloudflarePoint) => number) => (at ? f(at) : sum(f));
  const cachedShare = (p: { requests: number; cached: number }) => (p.requests ? p.cached / p.requests : 0);
  const shareNow = at
    ? cachedShare(at)
    : cachedShare({ requests: sum((p) => p.requests), cached: sum((p) => p.cached) });
  const when = at
    ? new Date(at.at).toLocaleString(
        undefined,
        range === '1' ? { hour: 'numeric' } : { weekday: 'short', day: 'numeric' },
      )
    : null;
  let body;
  if (points.value) {
    body = (
      <div className="grid grid-cols-4 gap-2.5 @max-3xl:grid-cols-2">
        <Metric icon={PulseIcon} label="Requests" value={count(value((p) => p.requests))} detail={when ?? 'In total'}>
          <Sparkline series={[pick((p) => p.requests)]} hover={hover} onHover={setHover} />
        </Metric>
        <Metric
          icon={ArrowsDownUpIcon}
          label="Bandwidth"
          value={bytes(value((p) => p.bytes))}
          detail={when ?? 'Served'}
        >
          <Sparkline series={[pick((p) => p.bytes)]} hover={hover} onHover={setHover} />
        </Metric>
        <Metric
          icon={GaugeIcon}
          label="Cached"
          value={`${Math.round(shareNow * 100)} %`}
          detail={when ?? 'Of requests'}
        >
          <Sparkline series={[pick(cachedShare)]} max={1} hover={hover} onHover={setHover} />
        </Metric>
        <Metric
          icon={ShieldWarningIcon}
          label="Threats"
          value={count(value((p) => p.threats))}
          detail={when ?? 'Blocked'}
        >
          <Sparkline series={[pick((p) => p.threats)]} hover={hover} onHover={setHover} />
        </Metric>
      </div>
    );
  } else if (points.error) {
    body = <p className={`${PLATE} px-4 py-3.5 text-[13px] text-muted`}>{points.error}</p>;
  } else {
    body = <Skeleton className="h-[84px]" />;
  }
  return (
    <section aria-label="Traffic" className="@container">
      <SectionHead title="Traffic">
        <Tabs
          label="Range"
          value={range}
          options={[
            { id: '1', label: '24 hours' },
            { id: '7', label: '7 days' },
          ]}
          onChange={(r) => {
            setHover(null);
            setRange(r);
          }}
        />
      </SectionHead>
      {body}
    </section>
  );
}

function Settings({
  projectId,
  zoneId,
  detail,
}: {
  projectId: string;
  zoneId: string;
  detail: ReturnType<typeof useLoaded<CloudflareZoneDetail>>;
}) {
  const d = detail.value;
  const change = (
    setting: 'ssl' | 'always_use_https' | 'development_mode',
    value: string,
    apply: (d: CloudflareZoneDetail) => CloudflareZoneDetail,
  ) => {
    const before = detail.value;
    detail.set(apply);
    api.cloudflareSetSetting(projectId, zoneId, setting, value).then(
      () => setting === 'development_mode' && detail.reload(),
      (e: unknown) => {
        if (before) detail.set(() => before);
        notify.error('Could not change the setting', e, {
          retry: () => change(setting, value, apply),
        });
      },
    );
  };
  if (!d) return detail.error ? null : <Skeleton className="h-40" />;
  const hours = d.developmentLeft ? Math.ceil(d.developmentLeft / 3600) : null;
  return (
    <section aria-label="Settings">
      <SectionHead title="Settings" count={d.pageRules ? `${d.pageRules} page rules` : undefined} />
      <div className={`${PLATE} px-3.5`}>
        <Row label="SSL/TLS mode" detail="How Cloudflare reaches your server: Full (strict) checks its certificate.">
          <Select
            aria-label="SSL/TLS mode"
            disabled={d.ssl === null}
            value={d.ssl ?? ''}
            onChange={(e) => {
              const value = SSL.find((m) => m.id === e.target.value)?.id;
              if (value) change('ssl', value, (x) => ({ ...x, ssl: value }));
            }}
          >
            {d.ssl === null && <option value="">Unknown</option>}
            {SSL.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
        </Row>
        <Row label="Always use HTTPS" detail="Sends every http:// request to https://.">
          {d.alwaysHttps !== null && (
            <Toggle
              label="Always use HTTPS"
              on={d.alwaysHttps}
              onChange={(on) => change('always_use_https', on ? 'on' : 'off', (x) => ({ ...x, alwaysHttps: on }))}
            />
          )}
        </Row>
        <Row
          label="Development mode"
          detail={
            d.developmentMode && hours
              ? `The cache is bypassed for ${hours} more hour${hours > 1 ? 's' : ''}.`
              : 'Bypasses the cache for three hours, to see changes at once.'
          }
        >
          {d.developmentMode !== null && (
            <Toggle
              label="Development mode"
              on={d.developmentMode}
              onChange={(on) =>
                change('development_mode', on ? 'on' : 'off', (x) => ({
                  ...x,
                  developmentMode: on,
                  developmentLeft: on ? 3 * 3600 : null,
                }))
              }
            />
          )}
        </Row>
      </div>
    </section>
  );
}

function Row({ label, detail, children }: { label: string; detail: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-row-setting items-center gap-6 border-b border-border py-2.5 last:border-b-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{label}</span>
        <span className="text-xs leading-[17px] text-muted">{detail}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** Purging, everything or some URLs, always asked first. */
function Cache({ projectId, zone }: { projectId: string; zone: CloudflareZone }) {
  const { confirm } = useOverlay();
  const [urls, setUrls] = useState('');
  const [busy, setBusy] = useState(false);
  const list = urls.split(/[\s,]+/).filter(Boolean);
  async function purge(everything: boolean) {
    const ok = await confirm(
      everything
        ? {
            title: `Purge everything on ${zone.name}?`,
            body: 'Every cached file is dropped: the next visits go to your server until the cache fills again.',
            confirmLabel: 'Purge everything',
            danger: true,
          }
        : {
            title: `Purge ${list.length} URL${list.length > 1 ? 's' : ''}?`,
            body: list.join('\n'),
            confirmLabel: 'Purge',
          },
    );
    if (!ok) return;
    setBusy(true);
    try {
      await api.cloudflarePurge(projectId, zone.id, everything ? [] : list);
      notify.success(everything ? 'Cache purged' : 'URLs purged', 'Cloudflare drops them within seconds.');
      if (!everything) setUrls('');
    } catch (e) {
      notify.error('Could not purge the cache', e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Cache">
      <SectionHead title="Cache" />
      <div className={`${PLATE} flex flex-wrap items-center gap-2 px-3.5 py-3`}>
        <Input
          aria-label="URLs to purge"
          placeholder={`https://${zone.name}/styles.css, …`}
          className="min-w-64 flex-1"
          value={urls}
          onChange={(e) => setUrls(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && list.length > 0 && void purge(false)}
        />
        <Button disabled={busy || list.length === 0} onClick={() => void purge(false)}>
          Purge URLs
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void purge(true)}>
          Purge everything…
        </Button>
      </div>
    </section>
  );
}
