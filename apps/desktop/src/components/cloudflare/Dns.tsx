import { DotsThreeIcon, MagnifyingGlassIcon, PencilSimpleIcon, PlusIcon, TrashIcon } from '@getnothing/icons';
import { type FormEvent, useState } from 'react';

import { api } from '@/lib/api';
import type { CloudflareZone, DnsInput, DnsRecord } from '@/lib/cloudflare';
import { notify } from '@/lib/notify';

import { type MenuItem, useOverlay } from '../Overlay';
import { PLATE, PLATE_ROWS, SectionHead } from '../Plates';
import { Toggle } from '../SettingsParts';
import { SkeletonList } from '../Skeleton';
import { Button, IconButton, Input, Select } from '../ui';
import { Dialog, Field, useLoaded } from './parts';

const TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SRV', 'CAA', 'HTTPS', 'URI'];
const PROXIABLE = new Set(['A', 'AAAA', 'CNAME']);
const TTLS: { value: number; label: string }[] = [
  { value: 1, label: 'Auto' },
  { value: 60, label: '1 min' },
  { value: 300, label: '5 min' },
  { value: 1800, label: '30 min' },
  { value: 3600, label: '1 hr' },
  { value: 43_200, label: '12 hr' },
  { value: 86_400, label: '1 day' },
];

const ttlLabel = (ttl: number) => TTLS.find((t) => t.value === ttl)?.label ?? `${ttl} s`;

/** A record's name without the zone: `@` for the apex. */
function short(name: string, zone: string): string {
  if (name === zone) return '@';
  return name.endsWith(`.${zone}`) ? name.slice(0, -zone.length - 1) : name;
}

/** The zone's DNS records: search, add, edit, proxy on or off, delete after asking. */
export function DnsSection({ projectId, zone }: { projectId: string; zone: CloudflareZone }) {
  const records = useLoaded(`cloudflare-dns:${zone.id}`, () => api.cloudflareDns(projectId, zone.id));
  const { confirm, openMenu, openMenuAt } = useOverlay();
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<DnsInput | null>(null);

  const all = records.value ?? [];
  const q = query.trim().toLowerCase();
  const shown = [
    ...(q ? all.filter((r) => `${r.type} ${r.name} ${r.content} ${r.comment ?? ''}`.toLowerCase().includes(q)) : all),
  ].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));

  function save(input: DnsInput, then?: () => void) {
    const before = records.value;
    if (input.id) {
      const id = input.id;
      records.set((list) =>
        list.map((r) => (r.id === id ? { ...r, ...input, id, proxiable: PROXIABLE.has(input.type) } : r)),
      );
    }
    api.cloudflareDnsSave(projectId, zone.id, input).then(
      (saved) => {
        records.set((list) => (input.id ? list.map((r) => (r.id === saved.id ? saved : r)) : [...list, saved]));
        then?.();
      },
      (e: unknown) => {
        if (before) records.set(() => before);
        notify.error(input.id ? 'Could not save the record' : 'Could not add the record', e);
      },
    );
  }

  async function remove(record: DnsRecord) {
    const ok = await confirm({
      title: `Delete the ${record.type} record ${short(record.name, zone.name)}?`,
      body: `${record.name} → ${record.content}. Resolvers may keep it for its TTL (${ttlLabel(record.ttl)}).`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    const before = records.value;
    records.set((list) => list.filter((r) => r.id !== record.id));
    api.cloudflareDnsDelete(projectId, zone.id, record.id).catch((e: unknown) => {
      if (before) records.set(() => before);
      notify.error('Could not delete the record', e);
    });
  }

  const edit = (r: DnsRecord) => setEditing({ ...r });
  const menu = (r: DnsRecord): MenuItem[] => [
    { label: 'Edit…', icon: PencilSimpleIcon, onSelect: () => edit(r) },
    { label: 'Copy content', onSelect: () => void navigator.clipboard.writeText(r.content) },
    'separator',
    { label: 'Delete record…', icon: TrashIcon, danger: true, onSelect: () => void remove(r) },
  ];

  let body;
  if (records.value) {
    body =
      shown.length === 0 ? (
        <p className={`${PLATE} px-4 py-3.5 text-[13px] text-muted`}>
          {q ? `No record matches “${query}”.` : 'The zone has no record yet.'}
        </p>
      ) : (
        <div className={`${PLATE_ROWS} @container`} role="table" aria-label="DNS records">
          <div
            role="row"
            className="grid h-8 grid-cols-[64px_minmax(0,1fr)_minmax(0,1.6fr)_88px_64px_28px] items-center gap-3 px-3.5 text-xs text-faint"
          >
            <span role="columnheader">Type</span>
            <span role="columnheader">Name</span>
            <span role="columnheader">Content</span>
            <span role="columnheader">Proxy</span>
            <span role="columnheader">TTL</span>
            <span />
          </div>
          {shown.map((r) => (
            <div
              key={r.id}
              role="row"
              tabIndex={0}
              onDoubleClick={() => edit(r)}
              onKeyDown={(e) => e.key === 'Enter' && edit(r)}
              onContextMenu={(e) => openMenu(e, menu(r))}
              className="group grid min-h-11 grid-cols-[64px_minmax(0,1fr)_minmax(0,1.6fr)_88px_64px_28px] items-center gap-3 px-3.5 py-1.5 transition-colors duration-[120ms] hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
            >
              <span role="cell">
                <span className="rounded-chip bg-hover px-1.5 py-0.5 font-mono text-[11.5px] text-muted">{r.type}</span>
              </span>
              <span role="cell" className="truncate font-medium" title={r.name}>
                {short(r.name, zone.name)}
              </span>
              <span role="cell" className="flex min-w-0 flex-col">
                <span className="truncate font-mono text-xs" title={r.content}>
                  {r.priority !== null ? `${r.priority} ` : ''}
                  {r.content}
                </span>
                {r.comment && <span className="truncate text-xs text-faint">{r.comment}</span>}
              </span>
              <span role="cell" className="flex items-center gap-2">
                {r.proxiable ? (
                  <>
                    <Toggle label={`Proxy ${r.name}`} on={r.proxied} onChange={(on) => save({ ...r, proxied: on })} />
                    <span className="text-xs text-faint">{r.proxied ? 'On' : 'Off'}</span>
                  </>
                ) : (
                  <span className="text-xs text-faint">DNS only</span>
                )}
              </span>
              <span role="cell" className="text-xs text-muted tabular-nums">
                {r.proxied ? 'Auto' : ttlLabel(r.ttl)}
              </span>
              <span role="cell">
                <IconButton
                  size="sm"
                  label="Record actions"
                  className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  onClick={(e) => {
                    const box = e.currentTarget.getBoundingClientRect();
                    openMenuAt(box.right - 200, box.bottom + 4, menu(r));
                  }}
                >
                  <DotsThreeIcon />
                </IconButton>
              </span>
            </div>
          ))}
        </div>
      );
  } else if (records.error) {
    body = <p className={`${PLATE} px-4 py-3.5 text-[13px] text-muted`}>{records.error}</p>;
  } else {
    body = <SkeletonList label="Loading DNS records" rows={6} />;
  }

  return (
    <section aria-label="DNS">
      <SectionHead title="DNS records" count={records.value ? all.length : undefined}>
        <div className="relative">
          <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint" />
          <Input
            aria-label="Search records"
            placeholder="Search"
            className="h-7 w-48 pl-7"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <Button
          variant="primary"
          onClick={() =>
            setEditing({
              id: null,
              type: 'A',
              name: '',
              content: '',
              proxied: true,
              ttl: 1,
              priority: null,
              comment: null,
            })
          }
        >
          <PlusIcon />
          Add record
        </Button>
      </SectionHead>
      {body}
      {editing && (
        <RecordDialog
          zone={zone.name}
          initial={editing}
          onClose={() => setEditing(null)}
          onSave={(input) => save(input, () => setEditing(null))}
        />
      )}
    </section>
  );
}

function RecordDialog({
  zone,
  initial,
  onClose,
  onSave,
}: {
  zone: string;
  initial: DnsInput;
  onClose: () => void;
  onSave: (input: DnsInput) => void;
}) {
  const [r, setR] = useState<DnsInput>({ ...initial, name: initial.name ? short(initial.name, zone) : '' });
  const proxiable = PROXIABLE.has(r.type);
  const hasPriority = r.type === 'MX' || r.type === 'SRV' || r.type === 'URI';
  const ready = r.name.trim() !== '' && r.content.trim() !== '';
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    const name = r.name.trim() === '@' ? zone : r.name.trim();
    onSave({
      ...r,
      name,
      proxied: proxiable && r.proxied,
      priority: hasPriority ? (r.priority ?? 10) : null,
      comment: r.comment?.trim() ? r.comment.trim() : null,
    });
  }
  return (
    <Dialog title={initial.id ? 'Edit record' : 'Add record'} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="flex gap-2">
          <Field label="Type" className="w-28">
            <Select
              className="h-8 border-border-strong! bg-panel"
              value={r.type}
              onChange={(e) => setR({ ...r, type: e.target.value })}
            >
              {TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </Select>
          </Field>
          <Field label={`Name (@ for ${zone})`} className="flex-1">
            <Input
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the dialog opens to type a name
              autoFocus
              placeholder="www"
              value={r.name}
              onChange={(e) => setR({ ...r, name: e.target.value })}
            />
          </Field>
        </div>
        <Field label={contentLabel(r.type)}>
          <Input
            className="font-mono text-xs!"
            value={r.content}
            onChange={(e) => setR({ ...r, content: e.target.value })}
          />
        </Field>
        <div className="flex items-end gap-2">
          {hasPriority && (
            <Field label="Priority" className="w-24">
              <Input
                type="number"
                min={0}
                max={65_535}
                value={r.priority ?? 10}
                onChange={(e) => setR({ ...r, priority: Number(e.target.value) })}
              />
            </Field>
          )}
          <Field label="TTL" className="w-28">
            <Select
              className="h-8 border-border-strong! bg-panel"
              disabled={proxiable && r.proxied}
              value={proxiable && r.proxied ? 1 : r.ttl}
              onChange={(e) => setR({ ...r, ttl: Number(e.target.value) })}
            >
              {TTLS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
          {proxiable && (
            <div className="flex h-8 items-center gap-2 pl-2">
              <Toggle label="Proxied" on={r.proxied} onChange={(on) => setR({ ...r, proxied: on })} />
              <span className="text-[13px] text-muted">Proxied through Cloudflare</span>
            </div>
          )}
        </div>
        <Field label="Comment">
          <Input value={r.comment ?? ''} onChange={(e) => setR({ ...r, comment: e.target.value })} />
        </Field>
        <div className="mt-1 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {initial.id ? 'Save' : 'Add record'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function contentLabel(type: string): string {
  switch (type) {
    case 'A':
      return 'IPv4 address';
    case 'AAAA':
      return 'IPv6 address';
    case 'CNAME':
      return 'Target';
    case 'MX':
      return 'Mail server';
    case 'NS':
      return 'Name server';
    default:
      return 'Content';
  }
}
