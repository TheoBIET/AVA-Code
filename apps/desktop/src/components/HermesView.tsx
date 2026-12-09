import { openUrl } from '@tauri-apps/plugin-opener';
import { Bot, Copy, ExternalLink, Globe, MessagesSquare, SquareTerminal, Wrench } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import {
  HERMES_DEFAULT_VERSION,
  type HermesConnector,
  type HermesInstall,
  type HermesOverview,
  type HermesSession,
  type LocalServer,
  api,
  errorMessage,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { formatAgo, formatCost } from '@/lib/format';

import { BrowserPane } from './BrowserPane';
import { MarkdownEditor } from './MarkdownEditor';
import { Skeleton, SkeletonList } from './Skeleton';
import { TerminalPane } from './TerminalPane';
import { Button, Input } from './ui';

const INSTALL_KEY = 'ava.hermes.install';

/**
 * The Hermes installs on this Mac and the one the Home's tabs show (the one picked, else the running one), shared by
 * the Hermes, Conversations and Memory tabs.
 */
export function useHermesInstall() {
  const [installs, setInstalls] = useState<HermesInstall[] | null>(() => peek('hermes.installs'));
  const [chosen, setChosen] = useState(() => localStorage.getItem(INSTALL_KEY));
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(
    () =>
      void api.hermesInstalls().then(
        (i) => setInstalls(keep('hermes.installs', i)),
        (e) => setError(errorMessage(e)),
      ),
    [],
  );
  useEffect(reload, [reload]);
  const install = installs?.find((i) => i.id === chosen) ?? installs?.find((i) => i.running) ?? installs?.[0];
  const choose = (id: string) => {
    localStorage.setItem(INSTALL_KEY, id);
    setChosen(id);
  };
  return { installs, install, choose, reload, error };
}

/**
 * The Home's Hermes tab: the Hermes Agent that orchestrates the projects, and its configuration. Its persona, model,
 * connectors (AVA's boards, Telegram, Discord), what it remembers, the skills it wrote and waits to have approved, read
 * from its install (a container or ~/.hermes).
 */
export function HermesView() {
  const { installs, install, choose, reload: loadInstalls, error: installsError } = useHermesInstall();
  const [overview, setOverview] = useState<HermesOverview | null>(null);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? installsError;

  const [versions, setVersions] = useState<string[]>([HERMES_DEFAULT_VERSION]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    void api.hermesVersions().then(setVersions, () => {});
  }, []);
  async function act(label: string, run: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await run();
      loadInstalls();
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(null);
  }
  const installId = install?.id;
  useEffect(() => {
    if (!installId) return;
    setOverview(peek(`hermes.overview:${installId}`));
    void api.hermesOverview(installId).then(
      (o) => setOverview(keep(`hermes.overview:${installId}`, o)),
      (e) => setError(errorMessage(e)),
    );
  }, [installId]);

  // The summary, Hermes's Webapp full screen in AVA's own browser, or its live console.
  const [view, setView] = useState<'summary' | 'webapp' | 'console'>('summary');
  const container = install?.id.startsWith('docker:') ? install.id.slice('docker:'.length) : null;
  const full = view !== 'summary';
  const views = [
    { id: 'summary' as const, label: 'Summary', icon: Bot, shown: true },
    { id: 'webapp' as const, label: 'Webapp', icon: Globe, shown: Boolean(install?.webapp) },
    { id: 'console' as const, label: 'Console', icon: SquareTerminal, shown: container !== null && install?.running },
  ].filter((v) => v.shown);

  const setUpCard = install?.id.startsWith('docker:') && (
    <SetUpCard
      install={install}
      busy={busy !== null}
      onSetUp={() =>
        void act(`Setting ${install.name} up for AVA: it restarts, this takes a minute…`, async () => {
          await api.hermesSetUp(install.id);
          setOverview(keep(`hermes.overview:${install.id}`, await api.hermesOverview(install.id)));
        })
      }
    />
  );

  return (
    <div className={`@container flex min-h-0 flex-1 animate-enter flex-col ${full ? '' : 'overflow-y-auto'}`}>
      <div
        className={`mx-auto flex w-full flex-col ${full ? 'min-h-0 flex-1 gap-3 px-6 pt-4 pb-4' : 'max-w-5xl gap-8 px-10 py-10'}`}
      >
        <header className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-accent/12 text-accent">
            <Bot className="size-5" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="text-xl font-semibold tracking-[-0.015em]">Hermes</h1>
            <p className="text-muted">
              {install
                ? `${install.name}${install.version ? ` ${install.version}` : ''} · ${install.running ? 'running' : 'stopped'}${overview?.model ? ` · ${overview.model}` : ''}`
                : 'The agent that orchestrates every project.'}
            </p>
          </div>
          {installs && installs.length > 1 && (
            <select
              aria-label="Hermes install"
              value={install?.id}
              onChange={(e) => choose(e.target.value)}
              className="h-8 rounded-md border border-border bg-panel px-2 text-[13px]"
            >
              {installs.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          )}
          {views.length > 1 && (
            <div className="flex h-8 items-center rounded-md border border-border p-0.5" role="group" aria-label="View">
              {views.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={view === id}
                  onClick={() => setView(id)}
                  className="flex h-full items-center gap-1.5 rounded px-2.5 text-[13px] text-muted hover:text-foreground aria-pressed:bg-hover aria-pressed:text-foreground"
                >
                  <Icon className="size-3.5" /> {label}
                </button>
              ))}
            </div>
          )}
        </header>

        {view === 'webapp' && install?.webapp && <Webapp install={install.id} url={install.webapp} />}
        {view === 'console' && container && (
          <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-panel">
            <TerminalPane
              key={container}
              projectId=""
              command={[
                'docker',
                'exec',
                container,
                'tail',
                '-n',
                '200',
                '-F',
                '/opt/data/logs/agent.log',
                '/opt/data/logs/gateway.log',
                '/opt/data/logs/errors.log',
              ]}
              agent={null}
              dir={null}
              visible
              onTitle={() => {}}
            />
          </div>
        )}
        {error && <p className="text-danger">{error}</p>}
        {busy && <p className="animate-pulse text-muted">{busy}</p>}
        {installs?.length === 0 && (
          <Card title="Hermes is optional">
            <p className="max-w-[65ch] text-muted">
              Hermes Agent (Nous Research) can orchestrate every project from here: it owns the agents’ memory vault,
              runs scheduled jobs and answers on Discord or Telegram. AVA Code installs it in Docker, as a pinned
              version, with its data in a volume, the memory vault when one is set (Memory tab), and its dashboard on
              this Mac only.
            </p>
            <VersionPicker
              versions={versions}
              current={null}
              disabled={busy !== null}
              action="Install"
              onPick={(v) =>
                void act(`Installing Hermes ${v}: pulling the image can take a few minutes…`, () =>
                  api.hermesInstall(v),
                )
              }
            />
          </Card>
        )}
        {!full && install?.id.startsWith('docker:') && install.oldDashboard && setUpCard}
        {!full && install?.id.startsWith('docker:') && (
          <VersionPicker
            versions={versions}
            current={install.version}
            disabled={busy !== null}
            action="Switch"
            onPick={(v) =>
              void act(`Moving ${install.name} to ${v}: its data and settings stay…`, () =>
                api.hermesSetVersion(install.id, v),
              )
            }
          />
        )}
        {!full && install && !overview && !error && <PageSkeleton />}

        {overview && !full && (
          <div className="grid items-start gap-6 @3xl:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex min-w-0 flex-col gap-6">
              <Card title="Persona" detail="SOUL.md">
                {install && (
                  <MarkdownEditor
                    key={install.id}
                    label="Hermes's persona"
                    placeholder="Who Hermes is, how it speaks, what it cares about…"
                    value={overview.soul ?? ''}
                    onSave={(text) =>
                      void api.hermesWriteSoul(install.id, text).then(
                        () => setOverview(keep(`hermes.overview:${install.id}`, { ...overview, soul: text })),
                        (e: unknown) => setError(errorMessage(e)),
                      )
                    }
                  />
                )}
              </Card>
              {overview.config && (
                <Card title="Configuration" detail="config.yaml">
                  <pre className="max-h-96 overflow-auto font-mono text-xs leading-relaxed text-muted">
                    {overview.config}
                  </pre>
                </Card>
              )}
            </div>
            <aside className="flex flex-col gap-6">
              {install?.id.startsWith('docker:') && <BoardsCard install={install.id} />}
              {install?.id.startsWith('docker:') && <ConnectorsCard install={install.id} />}
              {install?.id.startsWith('docker:') && <ProviderCard install={install.id} />}
              <Card title="Skills to approve" detail={String(overview.pendingSkills.length)}>
                {overview.pendingSkills.length === 0 && <p className="text-muted">Nothing waits.</p>}
                <ul className="flex flex-col gap-2">
                  {dedupe(overview.pendingSkills).map(({ skill, count }) => (
                    <li key={skill.id} className="flex items-start gap-2 text-[13px]">
                      <span className="mt-0.5 rounded bg-hover px-1 font-mono text-[10px] text-muted">
                        {skill.action === 'create' ? 'new' : 'edit'}
                      </span>
                      <span className="min-w-0 flex-1">{skill.summary || skill.id}</span>
                      {count > 1 && <span className="text-xs text-faint">×{count}</span>}
                    </li>
                  ))}
                </ul>
              </Card>
              <Memory title="Remembers" detail="MEMORY.md" entries={overview.memory} />
              <Memory title="About you" detail="USER.md" entries={overview.user} />
              {!install?.oldDashboard && setUpCard}
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Hermes's Webapp (Hermes Desktop in a browser), full screen in AVA's own browser. It asks for a sign-in: the account
 * is in the container's environment, read when asked, so the password is one click away and AVA keeps no copy.
 */
function Webapp({ install, url }: { install: string; url: string }) {
  const [copied, setCopied] = useState(false);
  const [username, setUsername] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.hermesSignIn(install).then(
      (s) => setUsername(s?.username ?? null),
      () => setUsername(null),
    );
  }, [install]);
  async function copy() {
    try {
      const signIn = await api.hermesSignIn(install);
      if (!signIn) return setError('No sign-in in the container: set Hermes up for AVA (Summary).');
      await navigator.clipboard.writeText(signIn.password);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border">
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-border px-3 text-[13px] text-muted">
        {username && (
          <span>
            Sign in as <span className="font-mono text-foreground">{username}</span>
          </span>
        )}
        {username && (
          <button
            type="button"
            onClick={() => void copy()}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-foreground"
          >
            <Copy className="size-3.5" /> {copied ? 'Copied' : 'Copy password'}
          </button>
        )}
        {error && <span className="text-danger">{error}</span>}
        <button
          type="button"
          onClick={() => void openUrl(url)}
          className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-foreground"
        >
          <ExternalLink className="size-3.5" /> Open in browser
        </button>
      </div>
      <div className="flex min-h-0 flex-1">
        <BrowserPane
          label="hermes-webapp"
          url={url}
          visible
          onDescribe={() => {}}
          onNewTab={(next) => void openUrl(next)}
        />
      </div>
    </div>
  );
}

/**
 * AVA's set-up of a Docker Hermes, run again whenever wanted: the Webapp in place of the deprecated dashboard, AVA's
 * orchestrator persona over Hermes's stock one, the first meeting where it gets to know the user, its unrelated skills
 * and plugins off, and the GitHub CLI with this Mac's token.
 */
function SetUpCard({ install, busy, onSetUp }: { install: HermesInstall; busy: boolean; onSetUp: () => void }) {
  return (
    <Card title="Set up for AVA" detail={install.oldDashboard ? 'old dashboard' : undefined}>
      <p className="max-w-[70ch] text-[13px] text-muted">
        {install.oldDashboard
          ? 'Hermes still runs its old web dashboard, which Hermes has replaced by the Webapp. '
          : ''}
        Makes Hermes AVA’s orchestrator: the Webapp, full screen here, with a sign-in of its own; AVA’s persona if it
        still has Hermes’s stock one; a first meeting where it asks you about yourself; its unrelated skills, plugins
        and kanban off; the GitHub CLI with this Mac’s account. Safe to run again: your own persona and memory stay.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={onSetUp}
        className={`flex h-8 w-fit items-center gap-1.5 rounded-md px-3 text-[13px] disabled:opacity-50 ${
          install.oldDashboard
            ? 'bg-accent font-medium text-on-accent hover:bg-accent-hover'
            : 'border border-border hover:border-border-strong'
        }`}
      >
        <Wrench className="size-3.5" /> {install.oldDashboard ? 'Set up (restarts Hermes)' : 'Set up again'}
      </button>
    </Card>
  );
}

/**
 * AVA's task boards as one of Hermes's MCP servers: with them, Hermes sees every project's board and can move the
 * work along, as the orchestrator of all of them. It writes as agents started outside AVA may (Settings, Integrations).
 */
function BoardsCard({ install }: { install: string }) {
  const [on, setOn] = useState<boolean | null>(() => peek(`hermes.boards:${install}`));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.hermesBoards(install).then(
      (has) => setOn(keep(`hermes.boards:${install}`, has)),
      () => setOn(false),
    );
  }, [install]);

  async function set(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api.hermesConnectBoards(install, next);
      setOn(keep(`hermes.boards:${install}`, next));
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  }

  return (
    <Card title="AVA's boards" detail="MCP">
      <p className="text-[13px] text-muted">
        {on
          ? 'Hermes sees every project’s board: ask it what is in progress, or to plan and move tasks.'
          : 'Give Hermes every project’s board, to ask it where things stand and have it plan and move tasks.'}
      </p>
      {on === null ? (
        <Skeleton className="h-8 w-full" />
      ) : (
        <div className="flex items-center gap-2">
          {on && (
            <span className="flex flex-1 items-center gap-1.5 text-xs text-success">
              <span className="size-1.5 rounded-full bg-success" /> Connected
            </span>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void set(!on)}
            className={`h-8 rounded-md text-[13px] disabled:opacity-50 ${
              on
                ? 'px-2 text-muted hover:bg-hover hover:text-foreground'
                : 'flex-1 bg-accent font-medium text-white hover:opacity-90'
            }`}
          >
            {busy && 'Restarting Hermes…'}
            {!busy && (on ? 'Disconnect' : 'Connect (restarts Hermes)')}
          </button>
        </div>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </Card>
  );
}

/** Providers Hermes knows, offered even before it has credentials for them. */
const PROVIDERS = ['anthropic', 'openai-codex', 'openrouter', 'nous', 'xai', 'deepseek', 'custom'];

/**
 * The model Hermes thinks with and its providers: the credentials it has (labels only), any provider and model to
 * switch to, an API key to give it (kept in Hermes's own store), and the model servers running on this Mac (Ollama,
 * LM Studio, LiteLLM) to switch it to one of theirs.
 */
function ProviderCard({ install }: { install: string }) {
  const [current, setCurrent] = useState<{ provider: string; model: string; baseUrl: string } | null>(null);
  const [providers, setProviders] = useState<{ id: string; credentials: string[] }[] | null>(null);
  const [servers, setServers] = useState<LocalServer[] | null>(null);
  const [choice, setChoice] = useState('');
  const [form, setForm] = useState({ provider: '', model: '', baseUrl: '' });
  const [key, setKey] = useState({ provider: '', value: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    void api.hermesModel(install).then(
      (m) => {
        setCurrent(m);
        setForm({ provider: m.provider, model: m.model, baseUrl: m.baseUrl });
      },
      () => setCurrent(null),
    );
    void api.hermesProviders(install).then(setProviders, () => setProviders([]));
    void api.localModelServers().then(setServers, () => setServers([]));
  }, [install]);
  useEffect(load, [load]);

  const options = (servers ?? []).flatMap((server) =>
    server.models.map((model) => ({ server, model, id: `${server.name}/${model}` })),
  );
  const picked = options.find((o) => o.id === choice);
  const known = [...new Set([...(providers ?? []).map((p) => p.id), ...PROVIDERS])];

  async function run(label: string, task: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await task();
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(null);
  }
  const field = 'h-8 rounded-md border border-border bg-panel px-2 font-mono text-xs';
  const action = 'h-8 rounded-md border border-border px-3 text-[13px] hover:border-border-strong disabled:opacity-50';

  return (
    <Card title="Model and providers" detail={current?.provider}>
      {current ? (
        <p className="font-mono text-xs break-all">{current.model || 'not set'}</p>
      ) : (
        <Skeleton className="h-3 w-40" />
      )}
      {providers && providers.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {providers.map((p) => (
            <li key={p.id} className="flex flex-wrap gap-x-2">
              <span className="font-mono">{p.id}</span>
              <span className="text-faint">{p.credentials.join(', ') || 'no credential'}</span>
            </li>
          ))}
        </ul>
      )}

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run('Restarting Hermes…', () => api.hermesUseModel(install, form.provider, form.baseUrl, form.model));
        }}
      >
        <select
          aria-label="Provider"
          value={form.provider}
          onChange={(e) => setForm({ ...form, provider: e.target.value })}
          className={field}
        >
          <option value="">A provider…</option>
          {known.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
        <Input
          aria-label="Model"
          placeholder="Model, e.g. claude-opus-5-5"
          value={form.model}
          onChange={(e) => setForm({ ...form, model: e.target.value })}
          className="font-mono text-xs"
        />
        <Input
          aria-label="Endpoint"
          placeholder="Endpoint (empty: the provider's own)"
          value={form.baseUrl}
          onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
          className="font-mono text-xs"
        />
        <button type="submit" disabled={!form.provider || !form.model.trim() || busy !== null} className={action}>
          Use it (restarts Hermes)
        </button>
      </form>

      <form
        className="flex flex-col gap-2 border-t border-border pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run('Giving Hermes the key…', async () => {
            await api.hermesAddKey(install, key.provider, key.value);
            setKey({ provider: '', value: '' });
          });
        }}
      >
        <span className="text-xs text-muted">An API key, kept in Hermes’s own credentials</span>
        <select
          aria-label="Key's provider"
          value={key.provider}
          onChange={(e) => setKey({ ...key, provider: e.target.value })}
          className={field}
        >
          <option value="">For…</option>
          {known
            .filter((id) => id !== 'custom')
            .map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
        </select>
        <Input
          type="password"
          aria-label="API key"
          placeholder="Paste the key"
          autoComplete="off"
          value={key.value}
          onChange={(e) => setKey({ ...key, value: e.target.value })}
          className="font-mono text-xs"
        />
        <button type="submit" disabled={!key.provider || !key.value.trim() || busy !== null} className={action}>
          Add the key
        </button>
      </form>

      {servers === null && <Skeleton className="h-8 w-full" />}
      {options.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <select aria-label="Local model" value={choice} onChange={(e) => setChoice(e.target.value)} className={field}>
            <option value="">A local model…</option>
            {(servers ?? []).map((server) => (
              <optgroup key={server.name} label={server.name}>
                {server.models.map((model) => (
                  <option key={model} value={`${server.name}/${model}`}>
                    {model}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <button
            type="button"
            disabled={!picked || busy !== null}
            onClick={() =>
              picked &&
              void run('Restarting Hermes…', () =>
                api.hermesUseModel(install, picked.server.provider, picked.server.baseUrl, picked.model),
              )
            }
            className={action}
          >
            Use it (restarts Hermes)
          </button>
        </div>
      )}
      {busy && <p className="animate-pulse text-xs text-muted">{busy}</p>}
      {error && <p className="text-xs text-danger">{error}</p>}
    </Card>
  );
}

/** The Hermes version to install or move to: the pinned one first, then the released ones. */
function VersionPicker({
  versions,
  current,
  disabled,
  action,
  onPick,
}: {
  versions: string[];
  current: string | null;
  disabled: boolean;
  action: string;
  onPick: (version: string) => void;
}) {
  const [version, setVersion] = useState(HERMES_DEFAULT_VERSION);
  const behind =
    current !== null &&
    current !== HERMES_DEFAULT_VERSION &&
    versions.indexOf(current) > versions.indexOf(HERMES_DEFAULT_VERSION);
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px]">
      {current && (
        <span className="text-muted">
          Version <span className="font-mono text-foreground">{current}</span>
          {behind && <span className="ml-2 text-warning">{HERMES_DEFAULT_VERSION} is recommended</span>}
        </span>
      )}
      <select
        aria-label="Hermes version"
        value={version}
        onChange={(e) => setVersion(e.target.value)}
        className="ml-auto h-8 rounded-md border border-border bg-panel px-2 font-mono text-xs"
      >
        {versions.map((v) => (
          <option key={v} value={v}>
            {v}
            {v === HERMES_DEFAULT_VERSION ? ' (recommended)' : ''}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={disabled || version === current}
        onClick={() => onPick(version)}
        className="h-8 rounded-md bg-accent px-3 font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
      >
        {action}
      </button>
    </div>
  );
}

/** Hermes often proposes the same skill several times: one row each, with how many times. */
function dedupe(skills: HermesOverview['pendingSkills']) {
  const rows = new Map<string, { skill: HermesOverview['pendingSkills'][number]; count: number }>();
  for (const skill of skills) {
    const key = skill.summary.trim().toLowerCase() || skill.id;
    const row = rows.get(key);
    if (row) row.count += 1;
    else rows.set(key, { skill, count: 1 });
  }
  return [...rows.values()];
}

function Memory({ title, detail, entries }: { title: string; detail: string; entries: string[] }) {
  return (
    <Card title={title} detail={detail}>
      {entries.length === 0 && <p className="text-muted">Nothing yet.</p>}
      <ul className="flex flex-col gap-2">
        {entries.map((entry) => (
          <li key={entry} className="border-l-2 border-border pl-2.5 text-[13px] text-muted">
            {entry}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Hermes's latest conversations: where they came from, the model, what they cost. */
function Sessions({ install }: { install: string }) {
  const [sessions, setSessions] = useState<HermesSession[] | null>(() => peek(`hermes.sessions:${install}`));
  useEffect(() => {
    void api.hermesSessions(install).then(
      (list) => setSessions(keep(`hermes.sessions:${install}`, list)),
      () => setSessions([]),
    );
  }, [install]);
  return (
    <Card title="Conversations" detail={sessions ? String(sessions.length) : undefined}>
      {!sessions && <SkeletonList dense rows={3} label="Reading Hermes's conversations" />}
      {sessions?.length === 0 && <p className="text-muted">No conversation yet.</p>}
      <ul className="stagger -mx-1 flex flex-col">
        {sessions?.map((s) => (
          <li key={s.id} className="flex items-center gap-3 rounded-md px-1 py-1.5 text-[13px]">
            <span className="w-16 shrink-0 truncate rounded bg-hover px-1.5 py-0.5 text-center font-mono text-[10px] text-muted">
              {s.source || 'cli'}
            </span>
            <span className={`min-w-0 flex-1 truncate ${s.title ? '' : 'text-muted'}`}>{s.title || 'Untitled'}</span>
            <span className="hidden shrink-0 truncate font-mono text-xs text-faint @2xl:block">{s.model}</span>
            <span className="w-14 shrink-0 text-right text-xs text-muted tabular-nums">
              {s.cost > 0 ? formatCost(s.cost) : `${s.messages} msg`}
            </span>
            <span className="w-16 shrink-0 text-right text-xs text-faint">{formatAgo(s.lastActivity)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The Home's Conversations tab: Hermes's latest conversations, from the CLI, Telegram, Discord, cron jobs… */
export function HermesConversations() {
  const { installs, install } = useHermesInstall();
  return (
    <div className="@container min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-6 px-10 py-10">
        <header className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-accent/12 text-accent">
            <MessagesSquare className="size-5" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="text-xl font-semibold tracking-[-0.015em]">Conversations</h1>
            <p className="text-muted">
              What Hermes was asked, wherever it was asked: terminal, Telegram, Discord, cron.
            </p>
          </div>
        </header>
        {!installs && <SkeletonList rows={6} label="Looking for Hermes" />}
        {installs?.length === 0 && <p className="text-muted">Install Hermes from the Hermes tab first.</p>}
        {install && !install.id.startsWith('docker:') && (
          <p className="text-muted">AVA reads conversations from a Hermes in Docker; this one is a folder.</p>
        )}
        {install?.id.startsWith('docker:') && <Sessions install={install.id} />}
      </div>
    </div>
  );
}

const CONNECTORS: Record<HermesConnector['id'], { name: string; token: string; allowed: string }> = {
  telegram: {
    name: 'Telegram',
    token: 'Bot token, from @BotFather',
    allowed: 'Telegram user ids allowed to talk to Hermes (ask @userinfobot)',
  },
  discord: {
    name: 'Discord',
    token: 'Bot token, from the Discord Developer Portal',
    allowed: 'Discord user ids allowed to talk to Hermes',
  },
};

/**
 * Telegram and Discord: Hermes answers there through its gateway. The bot token goes straight into Hermes's `.env`;
 * AVA keeps none, and only says whether one is set.
 */
function ConnectorsCard({ install }: { install: string }) {
  const [connectors, setConnectors] = useState<HermesConnector[] | null>(() => peek(`hermes.connectors:${install}`));
  const [editing, setEditing] = useState<HermesConnector['id'] | null>(null);
  const load = useCallback(
    () =>
      void api.hermesConnectors(install).then(
        (list) => setConnectors(keep(`hermes.connectors:${install}`, list)),
        () => setConnectors([]),
      ),
    [install],
  );
  useEffect(load, [load]);
  return (
    <Card title="Connectors" detail="gateway">
      {!connectors && <SkeletonList dense rows={2} label="Reading Hermes's connectors" />}
      <ul className="flex flex-col gap-3">
        {connectors?.map((connector) => (
          <li key={connector.id} className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-[13px]">
              <span className="flex-1 font-medium">{CONNECTORS[connector.id].name}</span>
              <ConnectorState connector={connector} />
              <Button
                variant="ghost"
                aria-expanded={editing === connector.id}
                onClick={() => setEditing(editing === connector.id ? null : connector.id)}
              >
                {connector.configured ? 'Edit' : 'Set up'}
              </Button>
            </div>
            {editing === connector.id && (
              <ConnectorForm
                install={install}
                connector={connector}
                onDone={() => {
                  setEditing(null);
                  load();
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ConnectorState({ connector }: { connector: HermesConnector }) {
  if (!connector.configured) return <span className="text-xs text-faint">Not set up</span>;
  const connected = connector.state === 'connected';
  return (
    <span
      title={connector.error ?? undefined}
      className={`flex items-center gap-1.5 text-xs ${connected ? 'text-success' : 'text-warning'}`}
    >
      <span className={`size-1.5 rounded-full ${connected ? 'bg-success' : 'bg-warning'}`} />
      {connected ? 'Connected' : (connector.state ?? 'Waiting for Hermes')}
    </span>
  );
}

function ConnectorForm({
  install,
  connector,
  onDone,
}: {
  install: string;
  connector: HermesConnector;
  onDone: () => void;
}) {
  const info = CONNECTORS[connector.id];
  const [token, setToken] = useState('');
  const [allowed, setAllowed] = useState(connector.allowed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(remove: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api.hermesSetConnector(install, connector.id, token.trim() || null, allowed, remove);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  }
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
    >
      <Input
        type="password"
        autoComplete="off"
        aria-label={info.token}
        placeholder={connector.configured ? 'Keep the current token' : info.token}
        value={token}
        onChange={(e) => setToken(e.target.value)}
        className="font-mono text-xs"
      />
      <Input
        aria-label={info.allowed}
        placeholder={info.allowed}
        value={allowed}
        onChange={(e) => setAllowed(e.target.value)}
        className="font-mono text-xs"
      />
      <div className="flex items-center gap-2">
        {connector.configured && (
          <Button variant="danger" disabled={busy} onClick={() => void save(true)}>
            Remove
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          className="ml-auto"
          disabled={busy || (!connector.configured && !token.trim())}
        >
          {busy ? 'Restarting Hermes…' : 'Save (restarts Hermes)'}
        </Button>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </form>
  );
}

function Card({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-panel/60 p-4">
      <h2 className="flex items-baseline gap-2 font-medium">
        {title}
        {detail && <span className="font-mono text-xs font-normal text-faint">{detail}</span>}
      </h2>
      {children}
    </section>
  );
}

function PageSkeleton() {
  return (
    <div className="grid gap-6 @3xl:grid-cols-[minmax(0,1fr)_300px]" aria-busy="true" aria-label="Reading Hermes">
      <div className="skeleton h-64 rounded-xl" />
      <div className="flex flex-col gap-6">
        <div className="skeleton h-32 rounded-xl" />
        <div className="skeleton h-32 rounded-xl" />
      </div>
    </div>
  );
}
