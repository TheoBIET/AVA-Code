import { CheckCircleIcon, WarningIcon } from '@getnothing/icons';
import { useState } from 'react';

import { type MetricsSource, type Project, api, errorMessage } from '@/lib/api';
import { notify } from '@/lib/notify';

import { Card, FieldSelect, Row, Section } from '../SettingsParts';
import { Button, Input } from '../ui';

const AUTHS: { id: MetricsSource['auth']; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'bearer', label: 'Bearer token' },
  { id: 'basic', label: 'User and password' },
];

/** An address' scheme, host and port; null when it is not one. */
function originOf(url: string): string | null {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return null;
  }
}

/**
 * Settings › the project › Metrics source: the Prometheus-compatible API its pages' monitoring blocks read, and how AVA
 * signs in to it. The token or password goes with the integrations' keys (`metrics.rs`), never into `ava.json`.
 */
export function MetricsSourceSettings({ project }: { project: Project }) {
  const source = project.metrics ?? null;
  const [url, setUrl] = useState(source?.url ?? '');
  const [auth, setAuth] = useState<MetricsSource['auth']>(source?.auth ?? 'none');
  const [user, setUser] = useState(source?.user ?? '');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);

  const changed =
    url.trim() !== (source?.url ?? '') ||
    auth !== (source?.auth ?? 'none') ||
    (auth === 'basic' && user.trim() !== (source?.user ?? '')) ||
    secret.trim() !== '';
  // A saved token or password goes on for the same way of signing in to the same server only (metrics.rs).
  const kept = (source?.secretSaved ?? false) && source?.auth === auth && originOf(url) === originOf(source.url);

  const test = () =>
    api.testMetricsSource(project.id).then(
      (text) => setCheck({ ok: true, text }),
      (e: unknown) => setCheck({ ok: false, text: errorMessage(e) }),
    );
  const save = () => {
    setBusy(true);
    setCheck(null);
    api
      .setMetricsSource(
        project.id,
        { url: url.trim(), auth, user: auth === 'basic' ? user.trim() : null },
        secret || null,
      )
      .then(
        (next) => {
          setSecret('');
          setUrl(next.metrics?.url ?? '');
          return test();
        },
        (e: unknown) => notify.error('Couldn’t save the metrics source', e),
      )
      .finally(() => setBusy(false));
  };
  const remove = () => {
    setBusy(true);
    api
      .setMetricsSource(project.id, null, null)
      .then(
        () => {
          setUrl('');
          setAuth('none');
          setUser('');
          setSecret('');
          setCheck(null);
        },
        (e: unknown) => notify.error('Couldn’t remove the metrics source', e),
      )
      .finally(() => setBusy(false));
  };

  return (
    <Section
      title="Metrics source"
      detail="A Prometheus-compatible API (Prometheus, Thanos, Mimir, VictoriaMetrics, Grafana Cloud) that this project’s monitoring blocks read. Its token or password stays out of ava.json, with the integrations’ keys."
    >
      <Card>
        <Row label="Address" detail="The API’s address, without /api/v1.">
          <Input
            aria-label="Metrics source address"
            className="w-72"
            placeholder="https://prometheus.example.com"
            spellCheck={false}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Row>
        <Row label="Sign in">
          <FieldSelect
            aria-label="How AVA signs in"
            value={auth}
            onChange={(e) => setAuth(AUTHS.find((a) => a.id === e.target.value)?.id ?? 'none')}
          >
            {AUTHS.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </FieldSelect>
        </Row>
        {auth === 'basic' && (
          <Row label="User">
            <Input
              aria-label="User"
              className="w-72"
              spellCheck={false}
              value={user}
              onChange={(e) => setUser(e.target.value)}
            />
          </Row>
        )}
        {auth !== 'none' && (
          <Row
            label={auth === 'bearer' ? 'Token' : 'Password'}
            detail={kept ? 'Saved. Type a new one to replace it.' : undefined}
          >
            <Input
              aria-label={auth === 'bearer' ? 'Token' : 'Password'}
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
        <Button onClick={save} disabled={busy || !url.trim() || !changed}>
          Save
        </Button>
        {source && (
          <>
            <Button variant="ghost" onClick={() => void test()} disabled={busy}>
              Test
            </Button>
            <Button variant="ghost" onClick={remove} disabled={busy}>
              Remove
            </Button>
          </>
        )}
        {check && (
          <span className={`flex min-w-0 items-center gap-1.5 text-[13px] ${check.ok ? 'text-muted' : ''}`}>
            {check.ok ? (
              <CheckCircleIcon className="size-4 shrink-0 text-success" />
            ) : (
              <WarningIcon className="size-4 shrink-0 text-warning" />
            )}
            <span className="truncate" title={check.text}>
              {check.text}
            </span>
          </span>
        )}
      </div>
    </Section>
  );
}
