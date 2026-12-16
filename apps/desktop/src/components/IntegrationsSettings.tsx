import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  EyeSlashIcon,
  GlobeIcon,
  KeyIcon,
  MagnifyingGlassIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useCallback, useEffect, useState } from 'react';
import type { SimpleIcon } from 'simple-icons';

import {
  type IntegrationSource,
  type Project,
  type ProjectIntegration,
  type ResolvedIntegration,
  api,
  errorMessage,
  logFailure,
} from '@/lib/api';
import {
  CATEGORIES,
  type CatalogIntegration,
  type IntegrationCategory,
  type IntegrationKey,
  SOURCE_LABEL,
  useCatalog,
} from '@/lib/integrations';

import { McpLogo } from './McpLogo';
import { useOverlay } from './Overlay';
import { loadLogos } from './ServiceIcon';
import { Button, IconButton, Input } from './ui';

export function useLogos() {
  const [logos, setLogos] = useState<Map<string, SimpleIcon> | null>(null);
  useEffect(() => {
    let live = true;
    void loadLogos().then((l) => live && setLogos(l));
    return () => {
      live = false;
    };
  }, []);
  return logos;
}

/** A brand's mark in a squircle tinted with its colour; near-black and near-white marks take the text colour. */
export function Logo({
  item,
  logos,
  size = 'md',
}: {
  item: CatalogIntegration;
  logos: Map<string, SimpleIcon> | null;
  size?: 'md' | 'lg';
}) {
  const box = size === 'lg' ? 'size-12 squircle' : 'size-8 squircle';
  const icon = item.icon ? logos?.get(item.icon) : undefined;
  if (!icon) return <McpLogo name={item.name} domain={item.domain} className={`${box} text-[14px]`} />;
  const n = Number.parseInt(icon.hex, 16);
  const luminance = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  const neutral = luminance < 0.18 || luminance > 0.92;
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center ${box} ${neutral ? 'bg-active text-foreground' : ''}`}
      style={neutral ? undefined : { background: `color-mix(in srgb, #${icon.hex} 13%, transparent)` }}
    >
      <svg viewBox="0 0 24 24" className="size-[52%]" fill={neutral ? 'currentColor' : `#${icon.hex}`}>
        <path d={icon.path} />
      </svg>
    </span>
  );
}

/** An opaque plate with its hairline (DESIGN.md › Materials). */
const PLATE = 'rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]';

/** The integrations connected for every project, read once and kept as the page changes them. */
function useGlobalIntegrations() {
  const [list, setList] = useState<ProjectIntegration[]>([]);
  useEffect(() => {
    let live = true;
    void api
      .integrationsGlobal()
      .then((l) => live && setList(l))
      .catch(logFailure('Couldn’t read the global integrations'));
    return () => {
      live = false;
    };
  }, []);
  return [list, setList] as const;
}

/** The integrations that apply to a project, with where each comes from; `reload` after a change. */
function useResolved(projectId: string | null) {
  const [list, setList] = useState<ResolvedIntegration[]>([]);
  const reload = useCallback(() => {
    if (!projectId) return;
    void api
      .integrationsResolved(projectId)
      .then(setList)
      .catch(logFailure('Couldn’t read the project’s integrations'));
  }, [projectId]);
  useEffect(reload, [reload]);
  return [list, reload] as const;
}

/** Where an integration that applies to a project comes from, as a small badge. */
export function SourceBadge({ source }: { source: IntegrationSource }) {
  return (
    <span className="rounded-chip px-1.5 text-[11.5px] leading-5 font-normal text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
      {SOURCE_LABEL[source]}
    </span>
  );
}

function ConnectedDot() {
  return (
    <span className="flex items-center gap-1.5 text-[12.5px] font-normal text-success">
      <span className="size-1.5 rounded-full bg-success" />
      Connected
    </span>
  );
}

/**
 * Integrations: connections to services, through their API keys, for every project (`project` null) or for one. A
 * project inherits those for every project and can override one with keys of its own. A catalog by category, with
 * their logos; a service opens on its own page, to paste, show or copy its keys.
 */
export function IntegrationsSettings({ project }: { project: Project | null }) {
  const catalog = useCatalog();
  const logos = useLogos();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<IntegrationCategory | 'all'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [globals, setGlobals] = useGlobalIntegrations();
  const [resolved, reload] = useResolved(project?.id ?? null);
  // What applies here: in a project, its own and those it inherits; else those for every project.
  const sources = new Map<string, IntegrationSource | null>(
    project ? resolved.map((r) => [r.id, r.source]) : globals.map((g) => [g.id, null]),
  );

  const current = catalog.find((i) => i.id === open);
  if (current) {
    return (
      <Detail
        key={current.id}
        item={current}
        project={project}
        connected={
          project
            ? (resolved.find((r) => r.id === current.id) ?? null)
            : (globals.find((g) => g.id === current.id) ?? null)
        }
        logos={logos}
        onSaved={(list) => {
          if (!project) setGlobals(list);
          reload();
          setOpen(null);
        }}
        onBack={() => setOpen(null)}
      />
    );
  }

  const q = query.trim().toLowerCase();
  const shown = catalog.filter(
    (i) =>
      (category === 'all' || i.category === category) &&
      (!q || `${i.name} ${i.description} ${i.domain}`.toLowerCase().includes(q)),
  );
  const mine = catalog.filter((i) => sources.has(i.id));

  return (
    <div className="flex flex-col gap-7">
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 @3xl:flex-row @3xl:items-end @3xl:gap-10">
          <p className="max-w-[68ch] text-muted @3xl:flex-1">
            {project ? (
              <>
                The services {project.name} is connected to. It inherits those connected for all projects, and can use
                keys of its own instead. Its agents get the keys in their terminals. Keys stay in ~/.ava/config.json,
                readable by you only.
              </>
            ) : (
              <>
                Connect a service once for all your projects, with its API key: every project inherits it, and its
                agents get the key in their terminals. A project can still use a key of its own. Keys stay in
                ~/.ava/config.json, readable by you only.
              </>
            )}
          </p>
          <label className="relative @3xl:ml-auto @3xl:w-72 @3xl:shrink-0">
            <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
            <Input
              className="w-full pl-8"
              placeholder="Search integrations"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Categories">
          {[{ id: 'all' as const, label: 'All' }, ...CATEGORIES].map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={category === c.id}
              onClick={() => setCategory(c.id)}
              className={`h-7 press rounded-chip px-2.5 text-[12.5px] ${
                category === c.id
                  ? 'bg-selected text-foreground shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim),inset_0_0_0_1px_var(--color-border)]'
                  : 'text-muted shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-hover hover:text-foreground'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {mine.length > 0 && !q && category === 'all' && (
        <section className="flex flex-col gap-2.5">
          <h3 className="text-[14px] font-semibold">
            Connected <span className="num font-normal text-faint">{mine.length}</span>
          </h3>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2.5">
            {mine.map((item) => {
              const source = sources.get(item.id) ?? null;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setOpen(item.id)}
                  className={`flex press flex-col gap-2.5 p-3 text-left hover:bg-hover ${PLATE}`}
                >
                  <span className="flex items-start gap-3">
                    <Logo item={item} logos={logos} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="font-medium">{item.name}</span>
                      <span className="line-clamp-2 text-[12.5px] leading-snug text-muted">{item.description}</span>
                    </span>
                  </span>
                  <span className="mt-auto flex items-center gap-2.5">
                    <ConnectedDot />
                    {source && <SourceBadge source={source} />}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {CATEGORIES.map((c) => {
        const items = shown.filter((i) => i.category === c.id);
        if (items.length === 0) return null;
        return (
          <section key={c.id} className="flex flex-col gap-2.5">
            <h3 className="text-[14px] font-semibold">{c.label}</h3>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2.5">
              {items.map((item) => {
                const source = sources.get(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setOpen(item.id)}
                    className={`flex press items-start gap-3 p-3 text-left hover:bg-hover ${PLATE}`}
                  >
                    <Logo item={item} logos={logos} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-center gap-2 font-medium">
                        {item.name}
                        {source === 'inherited' && (
                          <GlobeIcon className="ml-auto size-3.5 shrink-0 text-muted" title="Inherited" />
                        )}
                        {source !== undefined && source !== 'inherited' && (
                          <CheckIcon className="ml-auto size-4 shrink-0 text-success" title="Connected" />
                        )}
                      </span>
                      <span className="line-clamp-2 text-[12.5px] leading-snug text-muted">{item.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
      {catalog.length > 0 && shown.length === 0 && <p className="text-muted">No integration matches “{query}”.</p>}
    </div>
  );
}

/** One integration: its keys (masked; shown or copied after Touch ID), and connecting, overriding or reverting it. */
function Detail({
  item,
  project,
  connected,
  logos,
  onSaved,
  onBack,
}: {
  item: CatalogIntegration;
  /** Null: the page for every project. */
  project: Project | null;
  /** What applies: in a project, with where it comes from. */
  connected: ResolvedIntegration | ProjectIntegration | null;
  logos: Map<string, SimpleIcon> | null;
  /** The scope's integrations once saved. */
  onSaved: (list: ProjectIntegration[]) => void;
  onBack: () => void;
}) {
  const source: IntegrationSource | null = connected && 'source' in connected ? connected.source : null;
  const [overriding, setOverriding] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm } = useOverlay();
  const projectId = project?.id ?? null;
  // In a project, an inherited integration is read-only until it is overridden.
  const readOnly = source === 'inherited' && !overriding;
  // The keys saved for this scope: none yet while overriding.
  const saved = connected && !overriding ? connected.keys : [];
  const typed = item.keys.some((k) => values[k.name]?.trim());
  const missing = item.keys.some((k) => !saved.includes(k.name) && !values[k.name]?.trim());

  let saveLabel = 'Connect';
  if (overriding) saveLabel = 'Override';
  else if (connected) saveLabel = 'Save';

  async function save() {
    setBusy('save');
    setError(null);
    try {
      const keys = Object.fromEntries(item.keys.map((k) => [k.name, values[k.name]?.trim() ?? '']));
      const list = await api.integrationConnect(projectId, item.id, keys);
      setValues({});
      onSaved(list);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const revert = source === 'override';
    let body = `Its keys are removed.`;
    if (revert) body = `${project?.name} uses the keys for all projects again; its own are removed.`;
    else if (!project) body = 'Its keys are removed. Projects lose it, unless they have keys of their own.';
    const ok = await confirm({
      title: revert ? `Revert ${item.name} to global?` : `Disconnect ${item.name}?`,
      body,
      confirmLabel: revert ? 'Revert to global' : 'Disconnect',
      danger: !revert,
    });
    if (!ok) return;
    setBusy('remove');
    try {
      onSaved(await api.integrationDisconnect(projectId, item.id));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <button
        type="button"
        onClick={onBack}
        className="flex w-fit items-center gap-1.5 text-[13px] text-muted transition-colors hover:text-foreground"
      >
        <ArrowLeftIcon className="size-4" />
        Integrations
      </button>

      <header className="flex items-start gap-4">
        <Logo item={item} logos={logos} size="lg" />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="flex items-center gap-2.5 text-title font-semibold">
            {item.name}
            {source && <SourceBadge source={source} />}
            {connected && <ConnectedDot />}
          </h2>
          <p className="text-muted">{item.description}</p>
          <button
            type="button"
            onClick={() => void openUrl(`https://${item.domain}`)}
            className="flex w-fit items-center gap-1 text-[12.5px] text-faint transition-colors hover:text-foreground"
          >
            {item.domain}
            <ArrowSquareOutIcon className="size-3" />
          </button>
        </div>
      </header>

      {source === 'inherited' && !overriding && (
        <p className="flex items-start gap-2.5 rounded-plate bg-plate-2 px-3.5 py-3 text-[13px] text-muted">
          <GlobeIcon className="mt-0.5 size-4 shrink-0" />
          <span>
            Inherited from the integrations of all projects: its keys are read-only here. Override it to give{' '}
            {project?.name} keys of its own.
          </span>
        </p>
      )}
      {source === 'override' && (
        <p className="flex items-start gap-2.5 rounded-plate bg-plate-2 px-3.5 py-3 text-[13px] text-muted">
          <GlobeIcon className="mt-0.5 size-4 shrink-0" />
          <span>{project?.name} uses keys of its own in place of those for all projects.</span>
        </p>
      )}

      <section className="flex flex-col gap-3">
        {item.keys.map((k, i) => (
          <KeyField
            key={`${k.name}:${overriding}`}
            spec={k}
            keyUrl={i === 0 && !readOnly ? item.keyUrl : undefined}
            saved={saved.includes(k.name)}
            readOnly={readOnly}
            value={values[k.name] ?? ''}
            onChange={(value) => setValues((v) => ({ ...v, [k.name]: value }))}
            reveal={() => api.integrationReveal(projectId, item.id, k.name)}
          />
        ))}
        <p className="text-[12.5px] text-faint">
          {project ? `${project.name}’s terminals get ` : 'Every project’s terminals get '}
          {names(item.keys.map((k) => k.name))}, for the agents and the service’s CLI. The keys stay in
          ~/.ava/config.json, readable by you only; showing or copying one asks for Touch ID or your password.
        </p>
        {item.note && <p className="text-[12.5px] text-faint">{item.note}</p>}
      </section>

      {error && <p className="text-[13px] text-danger">{error}</p>}

      <div className="flex items-center gap-2">
        {readOnly ? (
          <Button variant="primary" onClick={() => setOverriding(true)}>
            Override for this project
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={busy !== null || missing || (Boolean(connected) && !overriding && !typed)}
            onClick={() => void save()}
          >
            {busy === 'save' ? 'Saving…' : saveLabel}
          </Button>
        )}
        {overriding && (
          <Button
            variant="ghost"
            onClick={() => {
              setOverriding(false);
              setValues({});
            }}
          >
            Cancel
          </Button>
        )}
        {connected && source !== 'inherited' && (
          <Button
            variant={source === 'override' ? 'secondary' : 'danger'}
            disabled={busy !== null}
            onClick={() => void remove()}
          >
            {busy === 'remove' && 'Removing…'}
            {busy !== 'remove' && (source === 'override' ? 'Revert to global' : 'Disconnect')}
          </Button>
        )}
      </div>
    </div>
  );
}

/** How long a key stays shown. */
const SHOWN_FOR = 30_000;

/**
 * A key: masked; Show and Copy ask for Touch ID or the password first. Saved and editable, typing replaces it; read-only
 * (inherited), it can only be shown or copied.
 */
function KeyField({
  spec,
  keyUrl,
  saved,
  readOnly,
  value,
  onChange,
  reveal,
}: {
  spec: IntegrationKey;
  keyUrl?: string;
  saved: boolean;
  readOnly: boolean;
  value: string;
  onChange: (value: string) => void;
  reveal: () => Promise<string | null>;
}) {
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (shown === null) return;
    const timer = window.setTimeout(() => setShown(null), SHOWN_FOR);
    return () => window.clearTimeout(timer);
  }, [shown]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function read(): Promise<string | null> {
    setBusy(true);
    setError(null);
    try {
      return await reveal();
    } catch (e) {
      setError(errorMessage(e));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function toggle() {
    if (shown !== null) return setShown(null);
    const key = await read();
    if (key !== null) setShown(key);
  }

  async function copy() {
    const key = shown ?? (await read());
    if (key === null) return;
    await navigator.clipboard.writeText(key);
    setCopied(true);
  }

  const masked = saved && !value;
  let placeholder = spec.placeholder ?? '';
  if (saved) placeholder = readOnly ? '••••••••••••••••••••' : '•••••••••••••••••••• · type to replace';

  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex items-center gap-2 text-[13px] font-medium">
        {spec.label}
        <code className="font-mono text-[11.5px] font-normal text-faint">{spec.name}</code>
        {keyUrl && (
          <button
            type="button"
            onClick={() => void openUrl(keyUrl)}
            className="ml-auto flex items-center gap-1 text-[12.5px] font-normal text-accent-text hover:underline"
          >
            Create one
            <ArrowSquareOutIcon className="size-3" />
          </button>
        )}
      </span>
      <span className="relative flex items-center">
        <KeyIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
        <Input
          type={shown !== null ? 'text' : 'password'}
          autoComplete="off"
          spellCheck={false}
          readOnly={readOnly || shown !== null}
          className={`w-full pl-8 font-mono ${saved ? 'pr-16' : ''} ${readOnly ? 'bg-plate-2' : ''}`}
          placeholder={placeholder}
          value={shown ?? value}
          onChange={(e) => onChange(e.target.value)}
        />
        {masked && (
          <span className="absolute right-1 flex items-center">
            <IconButton
              size="sm"
              label={shown !== null ? 'Hide' : 'Show'}
              disabled={busy}
              onClick={() => void toggle()}
            >
              {shown !== null ? <EyeSlashIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
            </IconButton>
            <IconButton size="sm" label={copied ? 'Copied' : 'Copy'} disabled={busy} onClick={() => void copy()}>
              {copied ? <CheckIcon className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}
            </IconButton>
          </span>
        )}
      </span>
      {error && <span className="text-[12.5px] text-danger">{error}</span>}
    </label>
  );
}

function names(keys: string[]) {
  return keys.map((k, i) => (
    <span key={k}>
      {i > 0 && (i === keys.length - 1 ? ' and ' : ', ')}
      <code className="font-mono text-[12px]">{k}</code>
    </span>
  ));
}
