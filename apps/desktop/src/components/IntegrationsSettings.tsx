import { openUrl } from '@tauri-apps/plugin-opener';
import { ArrowLeft, Check, ExternalLink, KeyRound, Search } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import type { SimpleIcon } from 'simple-icons';

import { type Project, type ProjectIntegration, api, errorMessage } from '@/lib/api';
import {
  CATALOG,
  CATEGORIES,
  type CatalogIntegration,
  type IntegrationCategory,
  type McpEntry,
} from '@/lib/integrations';

import { Toggle } from './AppearanceSettings';
import { useHermesInstall } from './HermesView';
import { McpLogo } from './McpLogo';
import { useOverlay } from './Overlay';
import { loadLogos } from './ServiceIcon';
import { Button, Input } from './ui';

function useLogos() {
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
function Logo({
  item,
  logos,
  size = 'md',
}: {
  item: CatalogIntegration;
  logos: Map<string, SimpleIcon> | null;
  size?: 'md' | 'lg';
}) {
  const box = size === 'lg' ? 'size-12 rounded-[13px]' : 'size-9 rounded-[10px]';
  const icon = item.icon ? logos?.get(item.icon) : undefined;
  if (!icon) return <McpLogo name={item.name} domain={item.domain} className={`${box} text-[14px]`} />;
  const n = Number.parseInt(icon.hex, 16);
  const luminance = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  const neutral = luminance < 0.18 || luminance > 0.92;
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center border border-border ${box} ${neutral ? 'bg-active text-foreground' : ''}`}
      style={neutral ? undefined : { background: `color-mix(in srgb, #${icon.hex} 13%, transparent)` }}
    >
      <svg viewBox="0 0 24 24" className="size-[52%]" fill={neutral ? 'currentColor' : `#${icon.hex}`}>
        <path d={icon.path} />
      </svg>
    </span>
  );
}

/** Where a connected integration goes, in a few words. */
function reach(connected: ProjectIntegration): string {
  return [connected.keys.length > 0 && 'Terminals', connected.server && '.mcp.json', connected.hermes && 'Hermes']
    .filter(Boolean)
    .join(' · ');
}

/**
 * The project's integrations, connected once for AVA, its agents and Hermes: a catalog by category, with their logos;
 * a service opens on its own page, to paste its keys and choose who gets them.
 */
export function IntegrationsSettings({ project }: { project: Project }) {
  const logos = useLogos();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<IntegrationCategory | 'all'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const connected = useMemo(() => new Map((project.integrations ?? []).map((i) => [i.id, i])), [project.integrations]);

  const current = CATALOG.find((i) => i.id === open);
  if (current) {
    return (
      <Detail
        key={current.id}
        item={current}
        project={project}
        connected={connected.get(current.id) ?? null}
        logos={logos}
        onBack={() => setOpen(null)}
      />
    );
  }

  const q = query.trim().toLowerCase();
  const shown = CATALOG.filter(
    (i) =>
      (category === 'all' || i.category === category) &&
      (!q || `${i.name} ${i.description} ${i.domain}`.toLowerCase().includes(q)),
  );
  const mine = CATALOG.filter((i) => connected.has(i.id));

  return (
    <div className="flex flex-col gap-7">
      <div className="flex flex-col gap-3">
        <p className="max-w-[68ch] text-muted">
          Connect a service once for {project.name}: its agents get its keys and its MCP server, Hermes the same, and
          AVA uses it where it can. Keys stay in your Mac’s keychain.
        </p>
        <label className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
          <Input
            className="w-full pl-8"
            placeholder="Search integrations"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Categories">
          {[{ id: 'all' as const, label: 'All' }, ...CATEGORIES].map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={category === c.id}
              onClick={() => setCategory(c.id)}
              className={`h-7 rounded-full border px-3 text-[12.5px] transition-colors duration-100 ${
                category === c.id
                  ? 'border-foreground/20 bg-active text-foreground'
                  : 'border-border text-muted hover:bg-hover hover:text-foreground'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {mine.length > 0 && !q && category === 'all' && (
        <section className="flex flex-col gap-2.5">
          <h3 className="text-[13px] font-medium text-muted">Connected · {mine.length}</h3>
          <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {mine.map((item) => {
              const it = connected.get(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setOpen(item.id)}
                  className="flex items-center gap-3 px-3.5 py-2.5 text-left transition-colors duration-100 first:rounded-t-lg last:rounded-b-lg hover:bg-hover"
                >
                  <Logo item={item} logos={logos} />
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{item.name}</span>
                    <span className="truncate text-[12.5px] text-muted">{it && reach(it)}</span>
                  </span>
                  <span className="ml-auto flex items-center gap-1.5 text-[12.5px] text-success">
                    <span className="size-1.5 rounded-full bg-success" />
                    Connected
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
            <h3 className="text-[13px] font-medium text-muted">{c.label}</h3>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2.5">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setOpen(item.id)}
                  className="flex items-start gap-3 rounded-lg border border-border p-3 text-left transition-colors duration-100 hover:border-border-strong hover:bg-hover"
                >
                  <Logo item={item} logos={logos} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-center gap-2 font-medium">
                      {item.name}
                      {connected.has(item.id) && (
                        <Check className="ml-auto size-4 shrink-0 text-success" aria-label="Connected" />
                      )}
                    </span>
                    <span className="line-clamp-2 text-[12.5px] leading-snug text-muted">{item.description}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        );
      })}
      {shown.length === 0 && <p className="text-muted">No integration matches “{query}”.</p>}
    </div>
  );
}

/** One integration: its keys, who gets them, what AVA does with them. */
function Detail({
  item,
  project,
  connected,
  logos,
  onBack,
}: {
  item: CatalogIntegration;
  project: Project;
  connected: ProjectIntegration | null;
  logos: Map<string, SimpleIcon> | null;
  onBack: () => void;
}) {
  const { install } = useHermesInstall();
  const hermesInstall = install?.id.startsWith('docker:') ? install.id : null;
  const [values, setValues] = useState<Record<string, string>>({});
  const [hermes, setHermes] = useState(connected ? connected.hermes !== null : true);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm } = useOverlay();

  const missing = item.keys.some((k) => !connected && !values[k.name]?.trim());
  const server: McpEntry | null = item.server ?? null;
  const giveHermes = hermes && hermesInstall !== null;
  const saveLabel = connected ? 'Save' : 'Connect';

  async function save() {
    setBusy('save');
    setError(null);
    try {
      const keys = Object.fromEntries(item.keys.map((k) => [k.name, values[k.name]?.trim() ?? '']));
      await api.integrationConnect(project.id, item.id, keys, server, giveHermes ? hermesInstall : null);
      setValues({});
      onBack();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const ok = await confirm({
      title: `Disconnect ${item.name}?`,
      body: `Its keys leave the keychain, its server leaves .mcp.json${connected?.hermes ? ' and Hermes' : ''}.`,
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    setBusy('remove');
    try {
      await api.integrationDisconnect(project.id, item.id);
      onBack();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }

  const keyNames = item.keys.map((k) => k.name);
  const does: { id: string; line: ReactNode }[] = [];
  if (keyNames.length > 0) {
    does.push({ id: 'env', line: <>The project’s terminals get {names(keyNames)}, for its agents and their CLIs.</> });
  }
  if (server) {
    does.push({
      id: 'mcp',
      line: project.path ? (
        <>
          <code className="font-mono text-[12px]">.mcp.json</code> gets a{' '}
          <code className="font-mono text-[12px]">{item.id}</code> server
          {keyNames.length > 0 && ', with a placeholder in place of each key, so the file can be committed'}.
        </>
      ) : (
        <>Its MCP server goes to .mcp.json once the project has a folder.</>
      ),
    });
  }
  if (giveHermes) {
    does.push({
      id: 'hermes',
      line: <>Hermes gets the same {keyNames.length > 0 ? 'keys and server' : 'server'}, for this project.</>,
    });
  }
  if (item.note) does.push({ id: 'note', line: item.note });

  return (
    <div className="flex flex-col gap-6">
      <button
        type="button"
        onClick={onBack}
        className="flex w-fit items-center gap-1.5 text-[13px] text-muted transition-colors hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        Integrations
      </button>

      <header className="flex items-start gap-4">
        <Logo item={item} logos={logos} size="lg" />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="flex items-center gap-2.5 text-[17px] font-semibold tracking-[-0.01em]">
            {item.name}
            {connected && (
              <span className="flex items-center gap-1.5 text-[12.5px] font-normal text-success">
                <span className="size-1.5 rounded-full bg-success" />
                Connected
              </span>
            )}
          </h2>
          <p className="text-muted">{item.description}</p>
          <button
            type="button"
            onClick={() => void openUrl(`https://${item.domain}`)}
            className="flex w-fit items-center gap-1 text-[12.5px] text-faint transition-colors hover:text-foreground"
          >
            {item.domain}
            <ExternalLink className="size-3" />
          </button>
        </div>
      </header>

      {item.keys.length > 0 && (
        <section className="flex flex-col gap-3">
          {item.keys.map((k) => (
            <label key={k.name} className="flex flex-col gap-1.5">
              <span className="flex items-center gap-2 text-[13px] font-medium">
                {k.label}
                <code className="font-mono text-[11.5px] font-normal text-faint">{k.name}</code>
                {k === item.keys[0] && item.keyUrl && (
                  <button
                    type="button"
                    onClick={() => item.keyUrl && void openUrl(item.keyUrl)}
                    className="ml-auto flex items-center gap-1 text-[12.5px] font-normal text-accent hover:underline"
                  >
                    Create one
                    <ExternalLink className="size-3" />
                  </button>
                )}
              </span>
              <span className="relative">
                <KeyRound className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
                <Input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full pl-8 font-mono"
                  placeholder={connected?.keys.includes(k.name) ? 'Saved in the keychain' : (k.placeholder ?? '')}
                  value={values[k.name] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [k.name]: e.target.value }))}
                />
              </span>
            </label>
          ))}
        </section>
      )}

      {hermesInstall && (
        <div className="flex items-center gap-3 rounded-lg border border-border px-3.5 py-3">
          <img src="/hermes.png" alt="" className="size-7 rounded-md" />
          <span className="flex min-w-0 flex-col">
            <span className="font-medium">Give it to Hermes</span>
            <span className="text-[12.5px] text-muted">
              Hermes uses it for {project.name}, without connecting it again.
            </span>
          </span>
          <span className="ml-auto">
            <Toggle label="Give it to Hermes" on={hermes} onChange={setHermes} />
          </span>
        </div>
      )}

      {does.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-[13px] font-medium text-muted">What AVA does with it</h3>
          <ul className="flex flex-col gap-1.5 text-[13px]">
            {does.map(({ id, line }) => (
              <li key={id} className="flex gap-2">
                <Check className="mt-0.5 size-3.5 shrink-0 text-faint" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
          {keyNames.length > 0 && (
            <p className="text-[12.5px] text-faint">
              The keys stay in your Mac’s keychain: AVA’s data file keeps only their names.
            </p>
          )}
        </section>
      )}

      {error && <p className="text-[13px] text-danger">{error}</p>}

      <div className="flex items-center gap-2">
        <Button variant="primary" disabled={busy !== null || missing} onClick={() => void save()}>
          {busy === 'save' ? 'Connecting…' : saveLabel}
        </Button>
        {connected && (
          <Button variant="danger" disabled={busy !== null} onClick={() => void remove()}>
            {busy === 'remove' ? 'Disconnecting…' : 'Disconnect'}
          </Button>
        )}
      </div>
    </div>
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
