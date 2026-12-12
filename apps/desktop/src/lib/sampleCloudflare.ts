/**
 * Halden's Cloudflare account for the browser preview: the halden.dev zone (Halden Store's, matched from
 * store.halden.dev), its DNS, R2 buckets with objects, Pages projects and Workers. Changes stay in memory.
 */
import type {
  CloudflareBackend,
  CloudflarePoint,
  CloudflareZone,
  CloudflareZoneDetail,
  DnsRecord,
  R2Bucket,
  R2Object,
} from './cloudflare';

const SSL_MODES = ['off', 'flexible', 'full', 'strict'] as const;
const ACCOUNT = '7f3c2a91e04b4d6f9a1e5c8b2d7f0a63';
const hour = 3_600_000;
const day = 24 * hour;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const wait = (ms = 220) => new Promise((resolve) => setTimeout(resolve, ms));

const zone = (id: string, name: string, plan: string, status = 'active'): CloudflareZone => ({
  id,
  name,
  status,
  plan,
  nameServers: ['ingrid.ns.cloudflare.com', 'rob.ns.cloudflare.com'],
  originalRegistrar: null,
  paused: false,
  accountId: ACCOUNT,
  accountName: 'Halden',
});

export const SAMPLE_ZONES: CloudflareZone[] = [
  zone('z-halden-dev', 'halden.dev', 'Pro Website'),
  zone('z-halden-shop', 'halden.shop', 'Free Website', 'pending'),
  zone('z-tidewater', 'tidewater.surf', 'Free Website'),
];

const details: Record<string, CloudflareZoneDetail> = {
  'z-halden-dev': {
    ssl: 'strict',
    alwaysHttps: true,
    developmentMode: false,
    developmentLeft: null,
    pageRules: 2,
    expiresAt: '2027-08-19T00:00:00Z',
    autoRenew: true,
  },
};

const record = (
  id: string,
  type: string,
  name: string,
  content: string,
  extra: Partial<DnsRecord> = {},
): DnsRecord => ({
  id,
  type,
  name,
  content,
  proxied: false,
  proxiable: ['A', 'AAAA', 'CNAME'].includes(type),
  ttl: 1,
  priority: null,
  comment: null,
  ...extra,
});

let dns: DnsRecord[] = [
  record('r1', 'A', 'halden.dev', '203.0.113.24', { proxied: true, comment: 'Marketing site, Hetzner' }),
  record('r2', 'CNAME', 'www.halden.dev', 'halden.dev', { proxied: true }),
  record('r3', 'CNAME', 'store.halden.dev', 'halden-store.pages.dev', { proxied: true }),
  record('r4', 'CNAME', 'docs.halden.dev', 'halden-docs.pages.dev', { proxied: true }),
  record('r5', 'CNAME', 'api.halden.dev', 'payments-api-production.up.railway.app', {
    comment: 'Payments API on Railway',
  }),
  record('r6', 'CNAME', 'status.halden.dev', 'statuspage.betteruptime.com', { ttl: 3600 }),
  record('r7', 'MX', 'halden.dev', 'route1.mx.cloudflare.net', { priority: 12, ttl: 3600 }),
  record('r8', 'MX', 'halden.dev', 'route2.mx.cloudflare.net', { priority: 67, ttl: 3600 }),
  record('r9', 'MX', 'halden.dev', 'route3.mx.cloudflare.net', { priority: 89, ttl: 3600 }),
  record('r10', 'TXT', 'halden.dev', '"v=spf1 include:_spf.mx.cloudflare.net include:amazonses.com ~all"', {
    ttl: 3600,
  }),
  record('r11', 'TXT', '_dmarc.halden.dev', '"v=DMARC1; p=quarantine; rua=mailto:dmarc@halden.dev"', { ttl: 3600 }),
  record('r12', 'TXT', 'resend._domainkey.halden.dev', '"p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC7x2Kq…"', {
    ttl: 3600,
  }),
  record('r13', 'CAA', 'halden.dev', '0 issue "letsencrypt.org"', { ttl: 3600 }),
];
let seq = 100;

/** A smooth day of traffic, busier in the evening; a week, quieter at the weekend. */
function traffic(days: number): CloudflarePoint[] {
  const hourly = days <= 1;
  const n = hourly ? 24 : days;
  return Array.from({ length: n }, (_, i) => {
    const at = new Date(Date.now() - (n - 1 - i) * (hourly ? hour : day));
    const shape = hourly
      ? 0.55 + 0.45 * Math.sin(((at.getHours() - 9) / 24) * Math.PI * 2) + (i % 5) * 0.03
      : (at.getDay() % 6 === 0 ? 0.7 : 1) * (0.9 + (i % 3) * 0.06);
    const requests = Math.round((hourly ? 5200 : 118_000) * shape);
    return {
      at: hourly ? at.toISOString().slice(0, 13) + ':00:00Z' : at.toISOString().slice(0, 10),
      requests,
      cached: Math.round(requests * (0.68 + (i % 4) * 0.02)),
      bytes: requests * 46_000,
      threats: i % 7 === 3 ? 14 : i % 3,
    };
  });
}

let buckets: R2Bucket[] = [
  {
    name: 'docs-assets',
    location: 'ENAM',
    createdAt: ago(210 * day),
    storageClass: 'Standard',
    objects: 1204,
    size: 384_000_000,
  },
  {
    name: 'store-backups',
    location: 'WEUR',
    createdAt: ago(150 * day),
    storageClass: 'InfrequentAccess',
    objects: 212,
    size: 31_400_000_000,
  },
  {
    name: 'store-media',
    location: 'WEUR',
    createdAt: ago(300 * day),
    storageClass: 'Standard',
    objects: 18_342,
    size: 4_210_000_000,
  },
];

const PUBLIC: Record<string, string> = { 'store-media': 'https://media.halden.dev' };

const PRODUCTS = ['linen-shirt', 'wool-overshirt', 'canvas-tote', 'field-jacket', 'merino-crew', 'chore-coat'];
const COLOURS = ['sand', 'olive', 'ink', 'rust', 'stone', 'moss', 'clay', 'navy', 'oat', 'charcoal', 'sage', 'ochre'];

const objects: Record<string, R2Object[]> = {
  'store-media': [
    { key: 'favicon.ico', size: 15_086, uploaded: ago(300 * day) },
    { key: 'og-image.png', size: 214_330, uploaded: ago(41 * day) },
    { key: 'banners/winter-sale-2026.webp', size: 388_120, uploaded: ago(3 * day) },
    { key: 'banners/autumn-edit.webp', size: 402_771, uploaded: ago(70 * day) },
    { key: 'emails/order-confirmed-header.png', size: 88_002, uploaded: ago(12 * day) },
    { key: 'emails/logo@2x.png', size: 12_480, uploaded: ago(200 * day) },
    ...PRODUCTS.flatMap((p, i) =>
      COLOURS.flatMap((c, j) =>
        ['front', 'back'].map((side, k) => ({
          key: `products/${p}-${c}-${side}.webp`,
          size: 60_000 + ((i * 7919 + j * 104_729 + k * 13) % 90_000),
          uploaded: ago((i * 12 + j + k) * 7 * hour),
        })),
      ),
    ),
    { key: 'products/lookbook/winter-01.jpg', size: 1_840_112, uploaded: ago(4 * day) },
    { key: 'products/lookbook/winter-02.jpg', size: 2_012_480, uploaded: ago(4 * day) },
  ],
  'store-backups': [
    { key: 'postgres/2026-12-11.sql.gz', size: 148_220_331, uploaded: ago(5 * hour) },
    { key: 'postgres/2026-12-10.sql.gz', size: 147_903_118, uploaded: ago(29 * hour) },
    { key: 'postgres/2026-12-09.sql.gz', size: 147_511_026, uploaded: ago(53 * hour) },
  ],
  'docs-assets': [
    { key: 'screenshots/checkout.png', size: 512_330, uploaded: ago(20 * day) },
    { key: 'screenshots/dashboard.png', size: 610_004, uploaded: ago(20 * day) },
  ],
};

function list(bucket: string, prefix: string, cursor: string | null) {
  const all = objects[bucket] ?? [];
  const prefixes = new Set<string>();
  const here: R2Object[] = [];
  for (const o of all) {
    if (!o.key.startsWith(prefix)) continue;
    const rest = o.key.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash >= 0) prefixes.add(prefix + rest.slice(0, slash + 1));
    else here.push(o);
  }
  here.sort((a, b) => a.key.localeCompare(b.key));
  const start = cursor ? Number(cursor) : 0;
  const end = start + 100;
  return {
    objects: here.slice(start, end),
    prefixes: start === 0 ? [...prefixes].sort() : [],
    cursor: end < here.length ? String(end) : null,
  };
}

/** The sample backend's Cloudflare calls, but the three that read the sample projects. */
export const sampleCloudflare: Omit<
  CloudflareBackend,
  'cloudflareConnected' | 'cloudflareZones' | 'setCloudflareZone'
> = {
  cloudflareZone: async (_projectId, zoneId) => {
    await wait();
    return (
      details[zoneId] ?? {
        ssl: 'full',
        alwaysHttps: false,
        developmentMode: false,
        developmentLeft: null,
        pageRules: 0,
        expiresAt: null,
        autoRenew: null,
      }
    );
  },
  cloudflareAnalytics: async (_projectId, _zoneId, days) => {
    await wait(320);
    return traffic(days);
  },
  cloudflareSetSetting: async (_projectId, zoneId, setting, value) => {
    await wait();
    const detail = details[zoneId];
    if (!detail) return;
    if (setting === 'ssl') detail.ssl = SSL_MODES.find((m) => m === value) ?? detail.ssl;
    if (setting === 'always_use_https') detail.alwaysHttps = value === 'on';
    if (setting === 'development_mode') {
      detail.developmentMode = value === 'on';
      detail.developmentLeft = value === 'on' ? 3 * 3600 : null;
    }
  },
  cloudflarePurge: async () => {
    await wait(600);
  },
  cloudflareDns: async () => {
    await wait();
    return dns;
  },
  cloudflareDnsSave: async (_projectId, _zoneId, input) => {
    await wait();
    const id = input.id ?? `r${(seq += 1)}`;
    const saved: DnsRecord = { ...input, id, proxiable: ['A', 'AAAA', 'CNAME'].includes(input.type) };
    dns = input.id ? dns.map((r) => (r.id === id ? saved : r)) : [...dns, saved];
    return saved;
  },
  cloudflareDnsDelete: async (_projectId, _zoneId, recordId) => {
    await wait();
    dns = dns.filter((r) => r.id !== recordId);
  },
  cloudflareBuckets: async () => {
    await wait();
    return buckets;
  },
  cloudflareBucketCreate: async (_projectId, _accountId, name, location) => {
    await wait(500);
    const bucket = {
      name,
      location: location ?? 'WEUR',
      createdAt: new Date().toISOString(),
      storageClass: 'Standard',
      objects: 0,
      size: 0,
    };
    buckets = [...buckets, bucket].sort((a, b) => a.name.localeCompare(b.name));
    objects[name] = [];
    return bucket;
  },
  cloudflareBucketUrl: async (_projectId, _accountId, bucket) => {
    await wait(120);
    return PUBLIC[bucket] ?? null;
  },
  cloudflareObjects: async (_projectId, _accountId, bucket, prefix, cursor) => {
    await wait();
    return list(bucket, prefix, cursor);
  },
  cloudflareObjectUpload: async (_projectId, _accountId, bucket, key, data) => {
    await wait(700);
    const list = objects[bucket] ?? [];
    objects[bucket] = [
      ...list.filter((o) => o.key !== key),
      { key, size: Math.round((data.length * 3) / 4), uploaded: new Date().toISOString() },
    ];
  },
  cloudflareObjectDownload: async (_projectId, _accountId, _bucket, key) => {
    await wait(500);
    return `/Users/jules/Downloads/${key.split('/').pop() ?? key}`;
  },
  cloudflareObjectDelete: async (_projectId, _accountId, bucket, key) => {
    await wait();
    objects[bucket] = (objects[bucket] ?? []).filter((o) => o.key !== key);
  },
  cloudflareWorkers: async (_projectId, accountId, _zoneId, zoneName) => {
    await wait(400);
    const pages = (name: string, domain: string, commit: string, at: number, status = 'success') => ({
      name,
      domains: [`${name}.pages.dev`, domain],
      onZone: domain.endsWith(zoneName),
      url: `https://${domain}`,
      stage: 'deploy',
      status,
      branch: 'main',
      commit,
      deployedAt: ago(at),
      dashboard: `https://dash.cloudflare.com/${accountId}/pages/view/${name}`,
    });
    const worker = (name: string, routes: string[], at: number) => ({
      name,
      routes,
      modifiedAt: ago(at),
      dashboard: `https://dash.cloudflare.com/${accountId}/workers/services/view/${name}/production`,
    });
    const all = [
      pages('halden-store', 'store.halden.dev', 'Checkout: one page, Apple Pay first', 3 * hour),
      pages('halden-docs', 'docs.halden.dev', 'Webhooks: retry schedule and signatures', 26 * hour),
      pages('tidewater-site', 'tidewater.surf', 'Winter lessons and the new tide chart', 4 * day, 'failure'),
    ];
    return {
      pages: [...all].sort((a, b) => Number(b.onZone) - Number(a.onZone)),
      workers: zoneName.endsWith('halden.dev')
        ? [
            worker('image-resizer', ['img.halden.dev'], 9 * day),
            worker('store-edge', ['store.halden.dev/api/*', 'store.halden.dev/cart/*'], 2 * day),
          ]
        : [],
    };
  },
};

/** The zone a sample project's website belongs to, as `match_zone` finds it. */
export function sampleZoneFor(website: string | null): string | null {
  if (!website) return null;
  let host: string;
  try {
    host = new URL(website).hostname;
  } catch {
    return null;
  }
  const zones = SAMPLE_ZONES.filter((z) => host === z.name || host.endsWith(`.${z.name}`));
  return zones.sort((a, b) => b.name.length - a.name.length)[0]?.id ?? null;
}
