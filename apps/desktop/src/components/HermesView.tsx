import { Bot, Wrench } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import {
  HERMES_DEFAULT_VERSION,
  type HermesConnector,
  type HermesIntegration,
  type HermesInstall,
  type HermesOverview,
  type HermesSession,
  type LocalServer,
  api,
  errorMessage,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { formatAgo, formatCost } from '@/lib/format';
import { useCatalog } from '@/lib/integrations';
import { optimistic } from '@/lib/optimistic';
import { MACHINE } from '@/lib/platform';

import { Logo, useLogos } from './IntegrationsSettings';
import { MarkdownEditor } from './MarkdownEditor';
import { Toggle } from './SettingsParts';
import { SideLayout } from './SideLayout';
import { Skeleton, SkeletonList } from './Skeleton';
import { Button, Input } from './ui';

const INSTALL_KEY = 'ava.hermes.install';

/**
 * The Hermes installs on this Mac and the one the Home's tabs show (the one picked, else the running one), shared by
 * the Chat, Dashboard, Automations, Logs, Memory and Configuration tabs.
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
 * The Home's Configuration tab: the Hermes Agent that orchestrates the projects, and its configuration. Its install
 * and version, AVA's set-up, its persona, model and providers, connectors (AVA's boards, Telegram, Discord), what it
 * remembers, the skills it wrote and waits to have approved, read from its install (a container or ~/.hermes).
 */
export function HermesConfiguration() {
  const { installs, install, choose, reload: loadInstalls, error: installsError } = useHermesInstall();
  const [overview, setOverview] = useState<HermesOverview | null>(null);
  // Reading Hermes failed; failed actions go to a toast.
  const [loadError, setError] = useState<string | null>(null);
  const error = loadError ?? installsError;

  const [versions, setVersions] = useState<string[]>([HERMES_DEFAULT_VERSION]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    void api.hermesVersions().then(setVersions, () => {});
  }, []);
  async function act(label: string, failed: string, run: () => Promise<void>) {
    setBusy(label);
    await optimistic({ call: run, commit: loadInstalls, error: failed });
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

  const setUpCard = install?.id.startsWith('docker:') && (
    <SetUpCard
      install={install}
      busy={busy !== null}
      onSetUp={() =>
        void act(
          `Setting ${install.name} up for AVA: it restarts, this takes a minute…`,
          'Couldn’t set Hermes up',
          async () => {
            await api.hermesSetUp(install.id);
            setOverview(keep(`hermes.overview:${install.id}`, await api.hermesOverview(install.id)));
          },
        )
      }
    />
  );

  return (
    <div className="@container min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-5xl flex-col gap-8 px-10 py-10">
        <header className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-accent/12 text-accent">
            <Bot className="size-5" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="text-xl font-semibold tracking-[-0.015em]">Hermes configuration</h1>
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
        </header>

        {error && <p className="text-danger">{error}</p>}
        {busy && <p className="animate-pulse text-muted">{busy}</p>}
        {installs?.length === 0 && (
          <Card title="Hermes is optional">
            <p className="max-w-[65ch] text-muted">
              Hermes Agent (Nous Research) can orchestrate every project from here: it owns the agents’ memory vault,
              runs scheduled jobs and answers on Discord or Telegram. AVA Code installs it in Docker, as a pinned
              version, with its data in a volume, the memory vault when one is set (Memory tab), and its dashboard on
              this {MACHINE} only.
            </p>
            <VersionPicker
              versions={versions}
              current={null}
              disabled={busy !== null}
              action="Install"
              onPick={(v) =>
                void act(
                  `Installing Hermes ${v}: pulling the image can take a few minutes…`,
                  'Couldn’t install Hermes',
                  () => api.hermesInstall(v),
                )
              }
            />
          </Card>
        )}
        {install?.id.startsWith('docker:') && install.oldDashboard && setUpCard}
        {install?.id.startsWith('docker:') && (
          <VersionPicker
            versions={versions}
            current={install.version}
            disabled={busy !== null}
            action="Switch"
            onPick={(v) =>
              void act(
                `Moving ${install.name} to ${v}: its data and settings stay…`,
                'Couldn’t switch the version',
                () => api.hermesSetVersion(install.id, v),
              )
            }
          />
        )}
        {install && !overview && !error && <PageSkeleton />}

        {overview && (
          <SideLayout
            sideWidth={300}
            minWidth={720}
            sideLabel="Hermes at a glance"
            sideClassName="flex flex-col gap-6"
            side={
              <>
                {install?.id.startsWith('docker:') && <BoardsCard install={install.id} />}
                {install?.id.startsWith('docker:') && <ConnectorsCard install={install.id} />}
                {install?.id.startsWith('docker:') && <IntegrationsCard install={install.id} />}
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
              </>
            }
          >
            <div className="flex flex-col gap-6">
              <Card title="Persona" detail="SOUL.md">
                {install && (
                  <MarkdownEditor
                    key={install.id}
                    label="Hermes's persona"
                    placeholder="Who Hermes is, how it speaks, what it cares about…"
                    value={overview.soul ?? ''}
                    onSave={(text) =>
                      void optimistic({
                        apply: () => setOverview(keep(`hermes.overview:${install.id}`, { ...overview, soul: text })),
                        call: () => api.hermesWriteSoul(install.id, text),
                        rollback: () => setOverview(keep(`hermes.overview:${install.id}`, overview)),
                        error: 'Couldn’t save the persona',
                      })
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
          </SideLayout>
        )}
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
        and kanban off; the GitHub CLI with this {MACHINE}’s account. Safe to run again: your own persona and memory
        stay.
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
  useEffect(() => {
    void api.hermesBoards(install).then(
      (has) => setOn(keep(`hermes.boards:${install}`, has)),
      () => setOn(false),
    );
  }, [install]);

  /** Optimistic: the card says connected (or not) at once, while Hermes restarts. */
  async function set(next: boolean) {
    const before = on;
    setBusy(true);
    await optimistic({
      apply: () => setOn(next),
      call: () => api.hermesConnectBoards(install, next),
      commit: () => keep(`hermes.boards:${install}`, next),
      rollback: () => setOn(before),
      error: next ? 'Couldn’t connect the boards' : 'Couldn’t disconnect the boards',
    });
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

  async function run(label: string, failed: string, task: () => Promise<void>) {
    setBusy(label);
    await optimistic({ call: task, commit: load, error: failed });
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
          void run('Restarting Hermes…', 'Couldn’t switch the model', () =>
            api.hermesUseModel(install, form.provider, form.baseUrl, form.model),
          );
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
          void run('Giving Hermes the key…', 'Couldn’t add the key', async () => {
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
              void run('Restarting Hermes…', 'Couldn’t switch the model', () =>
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
export function Sessions({ install }: { install: string }) {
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

/**
 * The integrations connected for all projects, given to Hermes or not: its MCP server (`${env:KEY}` in its
 * config.yaml), and its keys in Hermes's terminal for the service's CLI. Each change restarts Hermes.
 */
function IntegrationsCard({ install }: { install: string }) {
  const cacheKey = `hermes.integrations:${install}`;
  const [list, setList] = useState<HermesIntegration[] | null>(() => peek(cacheKey));
  const [busy, setBusy] = useState<string | null>(null);
  const catalog = useCatalog();
  const logos = useLogos();
  useEffect(() => {
    void api.hermesIntegrations(install).then(
      (l) => setList(keep(cacheKey, l)),
      () => setList([]),
    );
  }, [install, cacheKey]);

  /** Optimistic: the switch moves at once, while Hermes restarts. */
  async function set(id: string, server: boolean, terminal: boolean) {
    const before = list;
    setBusy(id);
    await optimistic({
      apply: () => setList((l) => l?.map((i) => (i.id === id ? { ...i, server, terminal } : i)) ?? l),
      call: () => api.hermesIntegrationSet(install, id, server, terminal),
      commit: (l) => setList(keep(cacheKey, l)),
      rollback: () => setList(before),
      error: 'Couldn’t change what Hermes has',
    });
    setBusy(null);
  }

  return (
    <Card title="Integrations" detail="all projects">
      {!list && <SkeletonList dense rows={2} label="Reading Hermes's integrations" />}
      {list?.length === 0 && (
        <p className="text-[13px] text-muted">
          Integrations connected for all projects (Settings › Integrations) can be given to Hermes here.
        </p>
      )}
      <ul className="flex flex-col gap-3">
        {list?.map((it) => {
          const item = catalog.find((c) => c.id === it.id);
          if (!item) return null;
          return (
            <li key={it.id} className="flex flex-col gap-2">
              <div className="flex items-center gap-2.5 text-[13px]">
                <Logo item={item} logos={logos} />
                <span className="min-w-0 flex-1 font-medium">{item.name}</span>
                {busy === it.id && <span className="text-xs text-faint">Restarting…</span>}
              </div>
              {it.own ? (
                <p className="text-xs text-muted">
                  Hermes has its own {item.keys.map((k) => k.name).join(', ')}: AVA leaves it alone.
                </p>
              ) : (
                <div className="flex flex-col gap-1.5 pl-[46px] text-[13px]">
                  {item.server && (
                    <label className="flex items-center justify-between gap-2">
                      <span className="text-muted">MCP server</span>
                      <Toggle
                        label={`${item.name}'s MCP server`}
                        on={it.server}
                        onChange={(on) => busy === null && void set(it.id, on, it.terminal)}
                      />
                    </label>
                  )}
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-muted">Key in its terminal</span>
                    <Toggle
                      label={`${item.name}'s key in Hermes's terminal`}
                      on={it.terminal}
                      onChange={(on) => busy === null && void set(it.id, it.server, on)}
                    />
                  </label>
                </div>
              )}
            </li>
          );
        })}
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
  async function save(remove: boolean) {
    setBusy(true);
    await optimistic({
      call: () => api.hermesSetConnector(install, connector.id, token.trim() || null, allowed, remove),
      commit: onDone,
      error: remove ? `Couldn’t remove ${info.name}` : `Couldn’t save ${info.name}`,
    });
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
