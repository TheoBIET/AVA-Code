/**
 * A project's Cloudflare (`cloudflare.rs`): its zone, DNS, the account's R2 buckets, its Workers and Pages. The token
 * is the project's Cloudflare integration key; AVA keeps only the zone picked.
 */
import { listen } from '@tauri-apps/api/event';
import { useEffect, useState } from 'react';

import { type Project, api } from './api';

export type CloudflareZone = {
  id: string;
  name: string;
  /** active, pending, initializing, moved… */
  status: string;
  plan: string | null;
  nameServers: string[];
  originalRegistrar: string | null;
  paused: boolean;
  accountId: string;
  accountName: string | null;
};

export type CloudflareZones = {
  zones: CloudflareZone[];
  /** The project's zone: the one picked, else one matched from its website. */
  zoneId: string | null;
  /** Matched, not picked. */
  matched: boolean;
};

export type CloudflareSsl = 'off' | 'flexible' | 'full' | 'strict';

export type CloudflareZoneDetail = {
  ssl: CloudflareSsl | null;
  alwaysHttps: boolean | null;
  developmentMode: boolean | null;
  /** Seconds left in development mode. */
  developmentLeft: number | null;
  pageRules: number | null;
  /** When the domain is at Cloudflare Registrar and the token may read it. */
  expiresAt: string | null;
  autoRenew: boolean | null;
};

/** One hour or one day of traffic. */
export type CloudflarePoint = { at: string; requests: number; cached: number; bytes: number; threats: number };

export type DnsRecord = {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied: boolean;
  proxiable: boolean;
  /** Seconds; 1 is Auto. */
  ttl: number;
  priority: number | null;
  comment: string | null;
};

/** A record to add (no id) or to edit. */
export type DnsInput = Omit<DnsRecord, 'id' | 'proxiable'> & { id: string | null };

export type R2Bucket = {
  name: string;
  location: string | null;
  createdAt: string | null;
  storageClass: string | null;
  objects: number | null;
  /** Bytes. */
  size: number | null;
};

export type R2Object = { key: string; size: number; uploaded: string | null };

export type R2Page = {
  objects: R2Object[];
  /** Folders under the prefix, each ending with `/`. */
  prefixes: string[];
  cursor: string | null;
};

export type PagesProject = {
  name: string;
  domains: string[];
  onZone: boolean;
  url: string | null;
  stage: string | null;
  /** success, failure, active, canceled… */
  status: string | null;
  branch: string | null;
  commit: string | null;
  deployedAt: string | null;
  dashboard: string;
};

export type CloudflareWorker = { name: string; routes: string[]; modifiedAt: string | null; dashboard: string };

export type CloudflareDeployments = { pages: PagesProject[]; workers: CloudflareWorker[] };

/** What the Cloudflare tab calls, each with the AVA project whose token it uses. */
export type CloudflareBackend = {
  cloudflareConnected: (projectId: string) => Promise<boolean>;
  cloudflareZones: (projectId: string) => Promise<CloudflareZones>;
  /** Keeps a zone as the project's; null goes back to matching one. */
  setCloudflareZone: (projectId: string, zoneId: string | null) => Promise<void>;
  cloudflareZone: (projectId: string, zoneId: string) => Promise<CloudflareZoneDetail>;
  /** By hour over 24 hours when `days` is 1, else by day. */
  cloudflareAnalytics: (projectId: string, zoneId: string, days: number) => Promise<CloudflarePoint[]>;
  cloudflareSetSetting: (
    projectId: string,
    zoneId: string,
    setting: 'ssl' | 'always_use_https' | 'development_mode',
    value: string,
  ) => Promise<void>;
  /** These URLs, or everything when empty. */
  cloudflarePurge: (projectId: string, zoneId: string, urls: string[]) => Promise<void>;
  cloudflareDns: (projectId: string, zoneId: string) => Promise<DnsRecord[]>;
  cloudflareDnsSave: (projectId: string, zoneId: string, record: DnsInput) => Promise<DnsRecord>;
  cloudflareDnsDelete: (projectId: string, zoneId: string, recordId: string) => Promise<void>;
  cloudflareBuckets: (projectId: string, accountId: string) => Promise<R2Bucket[]>;
  cloudflareBucketCreate: (
    projectId: string,
    accountId: string,
    name: string,
    location: string | null,
  ) => Promise<R2Bucket>;
  cloudflareBucketUrl: (projectId: string, accountId: string, bucket: string) => Promise<string | null>;
  cloudflareObjects: (
    projectId: string,
    accountId: string,
    bucket: string,
    prefix: string,
    cursor: string | null,
  ) => Promise<R2Page>;
  /** `data` is the file's bytes in base64. */
  cloudflareObjectUpload: (
    projectId: string,
    accountId: string,
    bucket: string,
    key: string,
    data: string,
    contentType: string | null,
  ) => Promise<void>;
  /** Saves it in ~/Downloads; gives back the path. */
  cloudflareObjectDownload: (projectId: string, accountId: string, bucket: string, key: string) => Promise<string>;
  cloudflareObjectDelete: (projectId: string, accountId: string, bucket: string, key: string) => Promise<void>;
  cloudflareWorkers: (
    projectId: string,
    accountId: string,
    zoneId: string,
    zoneName: string,
  ) => Promise<CloudflareDeployments>;
};

/** Sent when a project's Cloudflare integration may have changed, so the tab shows or hides. */
export const CLOUDFLARE_CHANGED = 'ava-cloudflare-changed';

/** The last answer per project, so the sidebar does not blink on a switch. */
const known = new Map<string, boolean>();

/**
 * Whether the project resolves a Cloudflare token (its own or the global one); null until known. Read again on focus
 * and when the integrations change.
 */
export function useCloudflareConnected(project: Project | null): boolean | null {
  const id = project?.id ?? null;
  const own = JSON.stringify(project?.integrations ?? []);
  const [connected, setConnected] = useState(() => (id ? (known.get(id) ?? null) : null));
  useEffect(() => {
    if (!id) return undefined;
    let live = true;
    setConnected(known.get(id) ?? null);
    const check = () =>
      void api.cloudflareConnected(id).then(
        (c) => {
          known.set(id, c);
          if (live) setConnected(c);
        },
        () => live && setConnected(false),
      );
    check();
    window.addEventListener('focus', check);
    window.addEventListener(CLOUDFLARE_CHANGED, check);
    const stop = '__TAURI_INTERNALS__' in window ? listen('integrations-changed', check) : null;
    return () => {
      live = false;
      window.removeEventListener('focus', check);
      window.removeEventListener(CLOUDFLARE_CHANGED, check);
      void stop?.then((unlisten) => unlisten());
    };
  }, [id, own]);
  return connected;
}

/** Whether the project has a Cloudflare tab: a zone already picked, or a token. */
export function useCloudflareShown(project: Project | null): boolean {
  const connected = useCloudflareConnected(project);
  return Boolean(project?.cloudflareZoneId) || connected === true;
}

/** Bytes as KB, MB, GB… */
export function bytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let value = n;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** A count as 1.2k, 3.4M. */
export function count(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`;
}
