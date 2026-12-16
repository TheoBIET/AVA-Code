import {
  CaretRightIcon,
  CopyIcon,
  DatabaseIcon,
  DownloadSimpleIcon,
  FileIcon,
  FolderIcon,
  GlobeIcon,
  LinkSimpleHorizontalIcon,
  PlusIcon,
  TrashIcon,
  UploadSimpleIcon,
} from '@getnothing/icons';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { type DragEvent, type FormEvent, useEffect, useRef, useState } from 'react';

import { api, errorMessage } from '@/lib/api';
import { type R2Bucket, type R2Object, bytes } from '@/lib/cloudflare';
import { openExternal } from '@/lib/externalLinks';
import { notify } from '@/lib/notify';
import { timeAgo } from '@/lib/time';

import { type MenuItem, useOverlay } from '../Overlay';
import { PLATE, PLATE_ROWS, ROW, SectionHead } from '../Plates';
import { SkeletonList } from '../Skeleton';
import { Button, IconButton, Input, Select } from '../ui';
import { useLoaded } from './parts';

/** R2's location hints, as Cloudflare names them. */
const LOCATIONS = [
  { id: '', label: 'Automatic' },
  { id: 'weur', label: 'Western Europe' },
  { id: 'eeur', label: 'Eastern Europe' },
  { id: 'enam', label: 'Eastern North America' },
  { id: 'wnam', label: 'Western North America' },
  { id: 'apac', label: 'Asia-Pacific' },
  { id: 'oc', label: 'Oceania' },
];
const MAX_UPLOAD = 100 * 1024 * 1024;

/** The account's R2 buckets, then one bucket's objects. */
export function R2Section({ projectId, accountId }: { projectId: string; accountId: string }) {
  const [open, setOpen] = useState<string | null>(null);
  if (open) {
    return <Bucket projectId={projectId} accountId={accountId} bucket={open} onBack={() => setOpen(null)} />;
  }
  return <Buckets projectId={projectId} accountId={accountId} onOpen={setOpen} />;
}

function Buckets({
  projectId,
  accountId,
  onOpen,
}: {
  projectId: string;
  accountId: string;
  onOpen: (name: string) => void;
}) {
  const buckets = useLoaded(`cloudflare-r2:${accountId}`, () => api.cloudflareBuckets(projectId, accountId));
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    try {
      const bucket = await api.cloudflareBucketCreate(projectId, accountId, name, location || null);
      buckets.set((list) => [...list, bucket].sort((a, b) => a.name.localeCompare(b.name)));
      setCreating(false);
      setName('');
      notify.success(`${bucket.name} created`);
    } catch (error) {
      notify.error('Could not create the bucket', error);
    } finally {
      setBusy(false);
    }
  }

  let body;
  if (buckets.value) {
    body = (
      <div className={PLATE_ROWS}>
        {creating && (
          <form onSubmit={(e) => void create(e)} className={`${ROW} bg-plate-2`}>
            <DatabaseIcon className="size-4 shrink-0 text-faint" />
            <Input
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the form opens to type a name
              autoFocus
              aria-label="Bucket name"
              aria-invalid={name !== '' && !valid}
              placeholder="store-media"
              className="h-7 flex-1"
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase())}
              onKeyDown={(e) => e.key === 'Escape' && setCreating(false)}
            />
            <Select
              aria-label="Location"
              className="h-7 border-border-strong! bg-panel"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            >
              {LOCATIONS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </Select>
            <Button variant="ghost" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!valid || busy}>
              Create
            </Button>
          </form>
        )}
        {buckets.value.length === 0 && !creating && (
          <p className="px-4 py-3.5 text-[13px] text-muted">The account has no bucket yet.</p>
        )}
        {buckets.value.map((b: R2Bucket) => (
          <button key={b.name} type="button" onClick={() => onOpen(b.name)} className={`${ROW} group hover:bg-hover`}>
            <DatabaseIcon className="size-4 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate font-medium">{b.name}</span>
            {b.storageClass === 'InfrequentAccess' && <span className="text-xs text-faint">Infrequent access</span>}
            <span className="w-16 text-right text-xs text-faint">{b.location?.toUpperCase() ?? ''}</span>
            <span className="w-24 text-right text-xs text-muted tabular-nums">
              {b.objects !== null ? `${b.objects.toLocaleString()} objects` : ''}
            </span>
            <span className="w-20 text-right text-xs text-muted tabular-nums">
              {b.size !== null ? bytes(b.size) : ''}
            </span>
            <span className="w-28 text-right text-xs text-faint">
              {b.createdAt ? `Created ${timeAgo(b.createdAt)}` : ''}
            </span>
            <CaretRightIcon className="size-3.5 shrink-0 text-faint opacity-0 group-hover:opacity-100" />
          </button>
        ))}
      </div>
    );
  } else if (buckets.error) {
    body = <p className={`${PLATE} px-4 py-3.5 text-[13px] text-muted`}>{buckets.error}</p>;
  } else {
    body = <SkeletonList label="Loading buckets" rows={3} />;
  }
  return (
    <section aria-label="R2">
      <SectionHead title="R2 buckets" count={buckets.value?.length}>
        <Button variant="primary" disabled={creating || !buckets.value} onClick={() => setCreating(true)}>
          <PlusIcon />
          New bucket
        </Button>
      </SectionHead>
      {body}
    </section>
  );
}

type Listing = { key: string; objects: R2Object[]; prefixes: string[]; cursor: string | null; error: string | null };

/** A bucket's folder: its folders and objects, a page at a time, and files dropped on it uploaded there. */
function Bucket({
  projectId,
  accountId,
  bucket,
  onBack,
}: {
  projectId: string;
  accountId: string;
  bucket: string;
  onBack: () => void;
}) {
  const { confirm, openMenu } = useOverlay();
  const [prefix, setPrefix] = useState('');
  const [listing, setListing] = useState<Listing | null>(null);
  const [version, setVersion] = useState(0);
  const [more, setMore] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const publicUrl = useLoaded(`cloudflare-r2-url:${accountId}:${bucket}`, () =>
    api.cloudflareBucketUrl(projectId, accountId, bucket),
  );
  const key = `${bucket}:${prefix}`;

  useEffect(() => {
    let live = true;
    api.cloudflareObjects(projectId, accountId, bucket, prefix, null).then(
      (page) => live && setListing({ key, ...page, error: null }),
      (e: unknown) => live && setListing({ key, objects: [], prefixes: [], cursor: null, error: errorMessage(e) }),
    );
    return () => {
      live = false;
    };
  }, [projectId, accountId, bucket, prefix, key, version]);

  const current = listing?.key === key ? listing : null;

  async function loadMore() {
    if (!current?.cursor) return;
    setMore(true);
    try {
      const page = await api.cloudflareObjects(projectId, accountId, bucket, prefix, current.cursor);
      setListing((l) =>
        l && l.key === key
          ? {
              ...l,
              objects: [...l.objects, ...page.objects],
              prefixes: [...l.prefixes, ...page.prefixes],
              cursor: page.cursor,
            }
          : l,
      );
    } catch (e) {
      notify.error('Could not read more objects', e);
    } finally {
      setMore(false);
    }
  }

  async function upload(files: File[]) {
    for (const file of files) {
      if (file.size > MAX_UPLOAD) {
        notify.error(`${file.name} is too large`, 'Files past 100 MB go through the dashboard or Wrangler.');
        continue;
      }
      setUploading((n) => n + 1);
      const toast = notify.loading(`Uploading ${file.name}`, `To ${bucket}/${prefix}`);
      try {
        const data = await base64(file);
        await api.cloudflareObjectUpload(projectId, accountId, bucket, prefix + file.name, data, file.type || null);
        notify.dismiss(toast);
        notify.success(`${file.name} uploaded`, `${bucket}/${prefix}${file.name}`);
      } catch (e) {
        notify.dismiss(toast);
        notify.error(`Could not upload ${file.name}`, e);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    setVersion((v) => v + 1);
  }

  async function download(o: R2Object) {
    try {
      const path = await api.cloudflareObjectDownload(projectId, accountId, bucket, o.key);
      notify.success('Downloaded', path);
      void revealItemInDir(path).catch((e: unknown) => notify.error('Couldn’t show it in Finder', e));
    } catch (e) {
      notify.error(`Could not download ${name(o.key)}`, e);
    }
  }

  async function remove(o: R2Object) {
    const ok = await confirm({
      title: `Delete ${name(o.key)}?`,
      body: `${bucket}/${o.key} is deleted from R2. This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    const before = listing;
    setListing((l) => (l ? { ...l, objects: l.objects.filter((x) => x.key !== o.key) } : l));
    api.cloudflareObjectDelete(projectId, accountId, bucket, o.key).catch((e: unknown) => {
      setListing(before);
      notify.error(`Could not delete ${name(o.key)}`, e);
    });
  }

  const urlOf = (o: R2Object) =>
    publicUrl.value ? `${publicUrl.value}/${o.key.split('/').map(encodeURIComponent).join('/')}` : null;
  const copy = (o: R2Object) => {
    const url = urlOf(o);
    if (!url) return;
    void navigator.clipboard.writeText(url);
    notify.success('Public URL copied', url);
  };
  const menu = (o: R2Object): MenuItem[] => [
    { label: 'Download', icon: DownloadSimpleIcon, onSelect: () => void download(o) },
    ...(urlOf(o)
      ? [
          { label: 'Copy public URL', icon: LinkSimpleHorizontalIcon, onSelect: () => copy(o) },
          { label: 'Open in browser', icon: GlobeIcon, onSelect: () => openExternal(urlOf(o) ?? '') },
        ]
      : []),
    { label: 'Copy key', icon: CopyIcon, onSelect: () => void navigator.clipboard.writeText(o.key) },
    'separator',
    { label: 'Delete…', icon: TrashIcon, danger: true, onSelect: () => void remove(o) },
  ];

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = [...e.dataTransfer.files];
    if (files.length) void upload(files);
  };
  const crumbs = prefix.split('/').filter(Boolean);

  let body;
  if (!current) {
    body = <SkeletonList label="Loading objects" rows={5} dense />;
  } else if (current.error) {
    body = <p className="px-4 py-3.5 text-[13px] text-muted">{current.error}</p>;
  } else if (current.objects.length === 0 && current.prefixes.length === 0) {
    body = (
      <p className="px-4 py-6 text-center text-[13px] text-muted">
        {prefix ? 'This folder is empty.' : 'This bucket is empty.'} Drop files here to upload them.
      </p>
    );
  } else {
    body = (
      <>
        {current.prefixes.map((p) => (
          <button key={p} type="button" onClick={() => setPrefix(p)} className={`${ROW} hover:bg-hover`}>
            <FolderIcon className="size-4 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate font-medium">{name(p)}</span>
            <CaretRightIcon className="size-3.5 shrink-0 text-faint" />
          </button>
        ))}
        {current.objects.map((o) => (
          <div
            key={o.key}
            onContextMenu={(e) => openMenu(e, menu(o))}
            className={`${ROW} group min-h-10 py-1 hover:bg-hover`}
          >
            <FileIcon className="size-4 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate" title={o.key}>
              {name(o.key)}
            </span>
            <span className="w-20 text-right text-xs text-muted tabular-nums">{bytes(o.size)}</span>
            <span className="w-28 text-right text-xs text-faint">{o.uploaded ? timeAgo(o.uploaded) : ''}</span>
            <span className="flex w-[84px] justify-end gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
              {urlOf(o) && (
                <IconButton size="sm" label="Copy public URL" onClick={() => copy(o)}>
                  <LinkSimpleHorizontalIcon />
                </IconButton>
              )}
              <IconButton size="sm" label="Download" onClick={() => void download(o)}>
                <DownloadSimpleIcon />
              </IconButton>
              <IconButton size="sm" variant="danger" label="Delete…" onClick={() => void remove(o)}>
                <TrashIcon />
              </IconButton>
            </span>
          </div>
        ))}
        {current.cursor && (
          <div className="flex justify-center py-2">
            <Button variant="ghost" disabled={more} onClick={() => void loadMore()}>
              {more ? 'Loading…' : 'Load more'}
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <section aria-label={`Bucket ${bucket}`}>
      <div className="mb-2.5 ml-0.5 flex min-h-[22px] items-center gap-1 text-[13px]">
        <button
          type="button"
          onClick={onBack}
          className="rounded-chip px-1 text-muted hover:bg-hover hover:text-foreground"
        >
          R2 buckets
        </button>
        <CaretRightIcon className="size-3 text-faint" />
        <button
          type="button"
          onClick={() => setPrefix('')}
          className={`rounded-chip px-1 hover:bg-hover ${crumbs.length ? 'text-muted hover:text-foreground' : 'font-semibold'}`}
        >
          {bucket}
        </button>
        {crumbs.map((c, i) => (
          <span key={c + i} className="flex items-center gap-1">
            <CaretRightIcon className="size-3 text-faint" />
            <button
              type="button"
              onClick={() => setPrefix(`${crumbs.slice(0, i + 1).join('/')}/`)}
              className={`rounded-chip px-1 hover:bg-hover ${i === crumbs.length - 1 ? 'font-semibold' : 'text-muted hover:text-foreground'}`}
            >
              {c}
            </button>
          </span>
        ))}
        <div className="ml-auto flex items-center gap-2">
          {publicUrl.value ? (
            <span className="text-xs text-faint">Public at {publicUrl.value.replace(/^https:\/\//, '')}</span>
          ) : (
            publicUrl.value === null && !publicUrl.error && <span className="text-xs text-faint">Private</span>
          )}
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              if (files.length) void upload(files);
            }}
          />
          <Button variant="primary" disabled={uploading > 0} onClick={() => input.current?.click()}>
            <UploadSimpleIcon />
            {uploading > 0 ? 'Uploading…' : 'Upload'}
          </Button>
        </div>
      </div>
      <div
        role="region"
        aria-label="Objects; drop files to upload"
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          const to = e.relatedTarget;
          if (!(to instanceof Node && e.currentTarget.contains(to))) setDragging(false);
        }}
        onDrop={onDrop}
        className={`${PLATE_ROWS} transition-shadow duration-[120ms] ${dragging ? 'shadow-[inset_0_0_0_2px_var(--color-accent)]!' : ''}`}
      >
        {body}
      </div>
      {dragging && (
        <p className="mt-2 text-center text-xs text-accent-text">
          Drop to upload to {bucket}/{prefix}
        </p>
      )}
    </section>
  );
}

/** The last part of a key or a folder. */
function name(key: string): string {
  return key.split('/').filter(Boolean).pop() ?? key;
}

/** A file's bytes in base64, through a data URL: fast, and nothing to chunk. */
function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : '';
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
}
