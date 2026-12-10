import { openUrl } from '@tauri-apps/plugin-opener';
import { ArrowLeft, Check, ExternalLink, Globe, KeyRound, Search } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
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
function reach(connected: ProjectIntegration, inProject: boolean): string {
  return [
    connected.keys.length > 0 && 'Terminals',
    connected.server && (inProject ? '.mcp.json' : 'Claude Code'),
    connected.hermes && 'Hermes',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The integrations connected for every project, read once and kept as the page changes them. */
function useGlobalIntegrations() {
  const [list, setList] = useState<ProjectIntegration[]>([]);
  useEffect(() => {
    let live = true;
    void api
      .integrationsGlobal()
      .then((l) => live && setList(l))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return [list, setList] as const;
}

/**
 * Integrations, connected once for AVA, the agents and Hermes: for every project (`project` null), or for one, whose own
 * keys win over those. A catalog by category, with their logos; a service opens on its own page, to paste its keys and
 * choose who gets them.
 */
export function IntegrationsSettings({ project }: { project: Project | null }) {
  const logos = useLogos();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<IntegrationCategory | 'all'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [globals, setGlobals] = useGlobalIntegrations();
  const own = project ? (project.integrations ?? []) : globals;
  const connected = new Map(own.map((i) => [i.id, i]));
  // A project also has those connected for every project, unless it has its own.
  const inherited = new Map(project ? globals.filter((g) => !connected.has(g.id)).map((i) => [i.id, i]) : []);

  const current = CATALOG.find((i) => i.id === open);
  if (current) {
    return (
      <Detail
        key={current.id}
        item={current}
        project={project}
        connected={connected.get(current.id) ?? null}
        global={project ? (globals.find((g) => g.id === current.id) ?? null) : null}
        logos={logos}
        onSaved={(list) => {
          if (!project) setGlobals(list);
          setOpen(null);
        }}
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
  const mine = CATALOG.filter((i) => connected.has(i.id) || inherited.has(i.id));

  return (
    <div className="flex flex-col gap-7">
      <div className="flex flex-col gap-3">
        <p className="max-w-[68ch] text-muted">
          {project ? (
            <>
              Services connected for {project.name} alone: its agents get their keys and MCP servers, Hermes the same,
              and AVA uses them where it can. Those connected for all projects apply here too, unless you give one a key
              of its own. Keys stay in your Mac’s keychain.
            </>
          ) : (
            <>
              Connect a service once for all your projects: every agent gets its keys and its MCP server, Hermes the
              same, and AVA uses it where it can. A project can still use a key of its own. Keys stay in your Mac’s
              keychain.
            </>
          )}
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
              const from = inherited.get(item.id);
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
                    <span className="truncate text-[12.5px] text-muted">
                      {it && reach(it, project !== null)}
                      {from && reach(from, false)}
                    </span>
                  </span>
                  {it ? (
                    <span className="ml-auto flex items-center gap-1.5 text-[12.5px] text-success">
                      <span className="size-1.5 rounded-full bg-success" />
                      Connected
                    </span>
                  ) : (
                    <span className="ml-auto flex items-center gap-1.5 text-[12.5px] text-muted">
                      <Globe className="size-3.5" />
                      All projects
                    </span>
                  )}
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
                      {inherited.has(item.id) && (
                        <Globe
                          className="ml-auto size-3.5 shrink-0 text-muted"
                          aria-label="Connected for all projects"
                        />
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
  global,
  logos,
  onSaved,
  onBack,
}: {
  item: CatalogIntegration;
  /** Null: connected for every project. */
  project: Project | null;
  connected: ProjectIntegration | null;
  /** In a project: the same integration connected for every project. */
  global: ProjectIntegration | null;
  logos: Map<string, SimpleIcon> | null;
  /** The scope's integrations once saved. */
  onSaved: (list: ProjectIntegration[]) => void;
  onBack: () => void;
}) {
  const { install } = useHermesInstall();
  const hermesInstall = install?.id.startsWith('docker:') ? install.id : null;
  const [values, setValues] = useState<Record<string, string>>({});
  const [hermes, setHermes] = useState(connected ? connected.hermes !== null : true);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm } = useOverlay();
  // Connected for every project, and this project has nothing of its own.
  const inherited = connected ? null : global;

  const missing = item.keys.some((k) => !connected && !values[k.name]?.trim());
  const server: McpEntry | null = item.server ?? null;
  const giveHermes = hermes && hermesInstall !== null;
  let saveLabel = 'Connect';
  if (connected) saveLabel = 'Save';
  else if (inherited) saveLabel = 'Use for this project';
  const projectId = project?.id ?? null;
  const forWhom = project ? project.name : 'every project';

  async function save() {
    setBusy('save');
    setError(null);
    try {
      const keys = Object.fromEntries(item.keys.map((k) => [k.name, values[k.name]?.trim() ?? '']));
      const list = await api.integrationConnect(projectId, item.id, keys, server, giveHermes ? hermesInstall : null);
      setValues({});
      onSaved(list);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const ok = await confirm({
      title: `Disconnect ${item.name}?`,
      body: `Its keys leave the keychain, its server leaves ${project ? '.mcp.json' : 'Claude Code'}${connected?.hermes ? ' and Hermes' : ''}.${global ? ' The project goes back to the one for all projects.' : ''}`,
      confirmLabel: 'Disconnect',
      danger: true,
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

  const keyNames = item.keys.map((k) => k.name);
  const does: { id: string; line: ReactNode }[] = [];
  if (keyNames.length > 0) {
    does.push({
      id: 'env',
      line: (
        <>
          {project ? 'The project’s terminals get ' : 'Every project’s terminals get '}
          {names(keyNames)}, for the agents and their CLIs.
        </>
      ),
    });
  }
  if (server) {
    const placeholders = keyNames.length > 0 && ', with a placeholder in place of each key';
    let mcp: ReactNode = (
      <>
        Claude Code gets a <code className="font-mono text-[12px]">{item.id}</code> server for every project
        {placeholders}.
      </>
    );
    if (project && !project.path) mcp = <>Its MCP server goes to .mcp.json once the project has a folder.</>;
    if (project?.path) {
      mcp = (
        <>
          <code className="font-mono text-[12px]">.mcp.json</code> gets a{' '}
          <code className="font-mono text-[12px]">{item.id}</code> server
          {placeholders && `${placeholders}, so the file can be committed`}.
        </>
      );
    }
    does.push({ id: 'mcp', line: mcp });
  }
  if (giveHermes) {
    does.push({
      id: 'hermes',
      line: (
        <>
          Hermes gets the same {keyNames.length > 0 ? 'keys and server' : 'server'}, for{' '}
          {project ? 'this project' : 'every project'}.
        </>
      ),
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

      {inherited && (
        <p className="flex items-start gap-2.5 rounded-lg border border-border bg-window/60 px-3.5 py-3 text-[13px] text-muted">
          <Globe className="mt-0.5 size-4 shrink-0" />
          <span>
            Connected for all projects{inherited.keys.length > 0 && ', and its key applies here'}. Paste a key below
            only if {project?.name} needs its own.
          </span>
        </p>
      )}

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
            <span className="text-[12.5px] text-muted">Hermes uses it for {forWhom}, without connecting it again.</span>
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
