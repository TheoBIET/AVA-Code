import { CheckCircleIcon, PlusIcon, WarningIcon } from '@getnothing/icons';
import { useState } from 'react';

import {
  type DataSource,
  type DataSourceInput,
  type DataSourceKind,
  type Project,
  type PrometheusAuth,
  type SslMode,
  api,
  errorMessage,
} from '@/lib/api';
import { SOURCE_KINDS, kindLabel, sourceAddress } from '@/lib/dataSources';
import { notify } from '@/lib/notify';

import { useOverlay } from '../Overlay';
import { Card, FieldSelect, Row, Section } from '../SettingsParts';
import { Button, Input } from '../ui';
import { Dialog } from './PageDialog';

const AUTHS: { id: PrometheusAuth; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'bearer', label: 'Bearer token' },
  { id: 'basic', label: 'User and password' },
];

const SSL_MODES: { id: SslMode; label: string }[] = [
  { id: 'disable', label: 'Off' },
  { id: 'prefer', label: 'When the server offers it' },
  { id: 'require', label: 'Required' },
  { id: 'verify', label: 'Required, certificate checked' },
];

/** An address' scheme, host and port; null when it is not one. */
function originOf(url: string): string | null {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return null;
  }
}

/** A blank source of a kind, to fill in. */
function blank(type: DataSourceKind['type']): DataSourceInput {
  if (type === 'postgres')
    return { type, name: 'PostgreSQL', host: '', port: 5432, database: '', user: '', sslmode: 'prefer' };
  if (type === 'grafana') return { type, name: 'Grafana', url: '' };
  return { type, name: 'Prometheus', url: '', auth: 'none' };
}

/** What a source needs before it can be saved. */
function complete(input: DataSourceInput): boolean {
  if (!input.name.trim()) return false;
  if (input.type === 'postgres') return Boolean(input.host.trim() && input.database.trim() && input.user.trim());
  return Boolean(input.url.trim());
}

/** Whether its saved secret goes on as it is: same server, same way of signing in (`datasources.rs`). */
function keepsSecret(before: DataSource | null, input: DataSourceInput): boolean {
  if (!before?.secretSaved || before.type !== input.type) return false;
  if (before.type === 'postgres' && input.type === 'postgres')
    return (
      before.host.trim().toLowerCase() === input.host.trim().toLowerCase() &&
      before.port === input.port &&
      before.database.trim() === input.database.trim() &&
      before.user.trim() === input.user.trim()
    );
  if (before.type === 'prometheus' && input.type === 'prometheus')
    return before.auth === input.auth && originOf(before.url) === originOf(input.url);
  if (before.type === 'grafana' && input.type === 'grafana') return originOf(before.url) === originOf(input.url);
  return false;
}

function secretDetail(kept: boolean, input: DataSourceInput): string | undefined {
  if (kept) return 'Saved. Type a new one to replace it.';
  if (input.type === 'grafana') return 'A service account’s token, with the Viewer role.';
  return undefined;
}

function secretLabel(input: DataSourceInput): string | null {
  if (input.type === 'postgres') return 'Password';
  if (input.type === 'grafana') return 'Service account token';
  if (input.auth === 'bearer') return 'Token';
  if (input.auth === 'basic') return 'Password';
  return null;
}

/**
 * A data source's form: what it is, where, and how AVA signs in. Saving tests it; its secret goes with the
 * integrations' keys (`datasources.rs`), never into `ava.json`.
 */
export function SourceForm({
  project,
  source,
  type,
  onSaved,
  onCancel,
}: {
  project: Project;
  /** The source changed; a new one of `type` when unset. */
  source: DataSource | null;
  type: DataSourceKind['type'];
  onSaved: (project: Project, id: string) => void;
  onCancel?: () => void;
}) {
  const [input, setInput] = useState<DataSourceInput>(() => {
    if (!source) return blank(type);
    const { secretSaved: _saved, ...rest } = source;
    return rest;
  });
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (patch: Partial<DataSourceInput>) => setInput((i) => ({ ...i, ...patch }) as DataSourceInput);
  const kept = keepsSecret(source, input);
  const secretName = secretLabel(input);

  const save = () => {
    setBusy(true);
    setCheck(null);
    api
      .saveDataSource(project.id, input, secret || null)
      .then(async ({ project: next, id }) => {
        setSecret('');
        const answer = await api.testDataSource(next.id, id).then(
          (text) => ({ ok: true, text }),
          (e: unknown) => ({ ok: false, text: errorMessage(e) }),
        );
        setCheck(answer);
        onSaved(next, id);
      })
      .catch((e: unknown) => setCheck({ ok: false, text: errorMessage(e) }))
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <Row label="Name" detail="How pages and the settings call it.">
          <Input
            aria-label="Source name"
            className="w-72"
            value={input.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </Row>
        {input.type === 'postgres' ? (
          <>
            <Row label="Host">
              <div className="flex w-72 gap-2">
                <Input
                  aria-label="Host"
                  className="min-w-0 flex-1"
                  placeholder="db.example.com"
                  spellCheck={false}
                  value={input.host}
                  onChange={(e) => set({ host: e.target.value })}
                />
                <Input
                  aria-label="Port"
                  className="w-20"
                  inputMode="numeric"
                  value={String(input.port)}
                  onChange={(e) => set({ port: Number(e.target.value.replace(/\D/g, '')) || 0 })}
                />
              </div>
            </Row>
            <Row label="Database">
              <Input
                aria-label="Database"
                className="w-72"
                spellCheck={false}
                value={input.database}
                onChange={(e) => set({ database: e.target.value })}
              />
            </Row>
            <Row label="User" detail="A user that may only read is best: AVA reads in read-only transactions anyway.">
              <Input
                aria-label="User"
                className="w-72"
                spellCheck={false}
                value={input.user}
                onChange={(e) => set({ user: e.target.value })}
              />
            </Row>
            <Row label="TLS">
              <FieldSelect
                aria-label="TLS"
                value={input.sslmode}
                onChange={(e) => set({ sslmode: e.target.value as SslMode })}
              >
                {SSL_MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </FieldSelect>
            </Row>
            <Row label="Limits" detail="A query’s longest run in seconds, and the rows it reads at most.">
              <div className="flex w-72 gap-2">
                <Input
                  aria-label="Timeout in seconds"
                  className="min-w-0 flex-1"
                  inputMode="numeric"
                  placeholder="15 s"
                  value={input.timeout ? String(input.timeout) : ''}
                  onChange={(e) => set({ timeout: Number(e.target.value.replace(/\D/g, '')) || null })}
                />
                <Input
                  aria-label="Rows at most"
                  className="min-w-0 flex-1"
                  inputMode="numeric"
                  placeholder="5000 rows"
                  value={input.maxRows ? String(input.maxRows) : ''}
                  onChange={(e) => set({ maxRows: Number(e.target.value.replace(/\D/g, '')) || null })}
                />
              </div>
            </Row>
          </>
        ) : (
          <Row
            label="Address"
            detail={input.type === 'grafana' ? 'Your Grafana’s address.' : 'The API’s address, without /api/v1.'}
          >
            <Input
              aria-label="Address"
              className="w-72"
              placeholder={input.type === 'grafana' ? 'https://grafana.example.com' : 'https://prometheus.example.com'}
              spellCheck={false}
              value={input.url}
              onChange={(e) => set({ url: e.target.value })}
            />
          </Row>
        )}
        {input.type === 'prometheus' && (
          <Row label="Sign in">
            <FieldSelect
              aria-label="How AVA signs in"
              value={input.auth}
              onChange={(e) => set({ auth: e.target.value as PrometheusAuth })}
            >
              {AUTHS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
        )}
        {input.type === 'prometheus' && input.auth === 'basic' && (
          <Row label="User">
            <Input
              aria-label="User"
              className="w-72"
              spellCheck={false}
              value={input.user ?? ''}
              onChange={(e) => set({ user: e.target.value })}
            />
          </Row>
        )}
        {secretName && (
          <Row label={secretName} detail={secretDetail(kept, input)}>
            <Input
              aria-label={secretName}
              type="password"
              className="w-72"
              placeholder={kept ? '••••••••' : ''}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </Row>
        )}
      </Card>
      <div className="flex items-center gap-2">
        <Button onClick={save} disabled={busy || !complete(input)}>
          {source ? 'Save' : 'Add'}
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            {source ? 'Close' : 'Cancel'}
          </Button>
        )}
        {check && <CheckLine check={check} />}
      </div>
    </div>
  );
}

function CheckLine({ check }: { check: { ok: boolean; text: string } }) {
  return (
    <span className={`flex min-w-0 items-center gap-1.5 text-[13px] ${check.ok ? 'text-muted' : ''}`}>
      {check.ok ? (
        <CheckCircleIcon className="size-4 shrink-0 text-success" />
      ) : (
        <WarningIcon className="size-4 shrink-0 text-warning" />
      )}
      <span className="line-clamp-2" title={check.text}>
        {check.text}
      </span>
    </span>
  );
}

/**
 * Settings › the project › Data sources: where its pages' monitoring blocks read. PostgreSQL databases, Grafana
 * instances and Prometheus APIs; added, changed, tested and removed here or from a page.
 */
export function DataSourcesSettings({ project }: { project: Project }) {
  const sources = project.sources ?? [];
  const [editing, setEditing] = useState<{ source: DataSource | null; type: DataSourceKind['type'] } | null>(null);
  const [checks, setChecks] = useState<Record<string, { ok: boolean; text: string }>>({});
  const { openMenu, confirm } = useOverlay();

  const test = (id: string) =>
    api.testDataSource(project.id, id).then(
      (text) => setChecks((c) => ({ ...c, [id]: { ok: true, text } })),
      (e: unknown) => setChecks((c) => ({ ...c, [id]: { ok: false, text: errorMessage(e) } })),
    );
  const remove = async (source: DataSource) => {
    const ok = await confirm({
      title: `Remove ${source.name}?`,
      body: 'Blocks that read it say so until they are mapped to another source. Its saved password or token goes too.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    api
      .removeDataSource(project.id, source.id)
      .then(() => setEditing(null))
      .catch((e: unknown) => notify.error('Couldn’t remove the data source', e));
  };

  return (
    <Section
      title="Data sources"
      detail="Where this project’s monitoring blocks read: PostgreSQL databases, your Grafana, Prometheus APIs. Passwords and tokens stay out of ava.json, with the integrations’ keys."
    >
      {sources.length > 0 && (
        <Card>
          {sources.map((s) => (
            <Row
              key={s.id}
              label={s.name}
              detail={
                <span className="flex flex-col gap-0.5">
                  <span className="truncate">
                    {kindLabel(s.type)} · {sourceAddress(s)} · <code className="text-[11.5px]">{s.id}</code>
                  </span>
                  {checks[s.id] && <CheckLine check={checks[s.id] ?? { ok: true, text: '' }} />}
                </span>
              }
            >
              <div className="flex shrink-0 gap-1">
                <Button variant="ghost" onClick={() => void test(s.id)}>
                  Test
                </Button>
                <Button variant="ghost" onClick={() => setEditing({ source: s, type: s.type })}>
                  Edit
                </Button>
                <Button variant="ghost" onClick={() => void remove(s)}>
                  Remove
                </Button>
              </div>
            </Row>
          ))}
        </Card>
      )}
      {editing ? (
        <SourceForm
          key={editing.source?.id ?? editing.type}
          project={project}
          source={editing.source}
          type={editing.type}
          onSaved={(next, id) =>
            setEditing({ source: next.sources?.find((s) => s.id === id) ?? null, type: editing.type })
          }
          onCancel={() => setEditing(null)}
        />
      ) : (
        <div>
          <Button
            variant="ghost"
            onClick={(e) =>
              openMenu(
                e,
                SOURCE_KINDS.map((k) => ({
                  label: k.label,
                  hint: k.about,
                  onSelect: () => setEditing({ source: null, type: k.type }),
                })),
              )
            }
          >
            <PlusIcon className="size-4" />
            Add a source
          </Button>
        </div>
      )}
    </Section>
  );
}

/** A dialog to add a source from a page: its kind picked first, the form after; `onAdded` gets its id. */
export function AddSourceDialog({
  project,
  type,
  onAdded,
  onClose,
}: {
  project: Project;
  /** The kind it should be (a dashboard's PostgreSQL), or the user picks one. */
  type?: DataSourceKind['type'] | null;
  onAdded: (project: Project, id: string) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<DataSourceKind['type'] | null>(type ?? null);
  return (
    <Dialog
      title="Add a data source"
      detail={kind ? SOURCE_KINDS.find((k) => k.type === kind)?.about : 'What this project’s blocks will read.'}
      onClose={onClose}
    >
      {kind ? (
        <SourceForm project={project} source={null} type={kind} onSaved={onAdded} onCancel={onClose} />
      ) : (
        <div className="flex flex-col gap-2">
          {SOURCE_KINDS.map((k) => (
            <button
              key={k.type}
              type="button"
              className="flex press flex-col items-start gap-0.5 rounded-control border border-border px-3 py-2.5 text-left hover:bg-hover"
              onClick={() => setKind(k.type)}
            >
              <span className="text-[13px] font-medium">{k.label}</span>
              <span className="text-[12px] text-muted">{k.about}</span>
            </button>
          ))}
        </div>
      )}
    </Dialog>
  );
}
