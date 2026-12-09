import { openUrl } from '@tauri-apps/plugin-opener';
import { Pause, Play, Plus, RotateCw, Search, Share2, Trash2, Wrench, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  type HermesApp,
  type HermesCronJob,
  type HermesInstall,
  type HermesMcp,
  type HermesSession,
  type McpServer,
  type Project,
  api,
  errorMessage,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { formatAgo } from '@/lib/format';
import { dockerAction, onBrowserEvent } from '@/lib/native';

import { BrowserPane } from './BrowserPane';
import { useHermesInstall } from './HermesView';
import { MarkdownEditor } from './MarkdownEditor';
import { SkeletonList } from './Skeleton';
import { TerminalPane } from './TerminalPane';
import { Input } from './ui';

/**
 * The Home's Hermes tabs that fill the page: Chat, Dashboard, Automations and Logs. Each needs a Hermes in Docker:
 * `docker exec` is how AVA reaches it.
 */
function useDockerHermes() {
  const { installs, install, reload } = useHermesInstall();
  const container = install?.id.startsWith('docker:') ? install.id.slice('docker:'.length) : null;
  return { installs, install, container, reload };
}

type HermesState = 'ready' | 'starting' | 'down';

/**
 * Whether there is a Hermes in Docker (`null` while AVA looks), and whether it answers: the Home shows its tabs only
 * when there is one, and opens them once it is `ready`. Checked every second and a half while it starts, then every
 * ten seconds, so a restart (a set-up, a new MCP server) closes them again until it is back.
 */
export function useHermesState() {
  const { installs, install, container, reload } = useDockerHermes();
  const [state, setState] = useState<HermesState | null>(null);
  const id = install?.id;
  const url = install?.webapp ?? null;
  useEffect(() => {
    if (!id || !container) return;
    let stopped = false;
    let timer = 0;
    const check = () =>
      void api.hermesState(id, url).then(
        (next) => {
          if (stopped) return;
          setState(next);
          timer = window.setTimeout(check, next === 'ready' ? 10_000 : 1500);
        },
        () => {
          if (!stopped) timer = window.setTimeout(check, 3000);
        },
      );
    check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [id, url, container]);
  return { present: installs === null ? null : container !== null, state: container ? state : null, reload };
}

/** While Hermes starts: its portrait, breathing, until its gateway answers. Stopped, a button starts it. */
export function HermesStarting({ state, onStarted }: { state: HermesState | null; onStarted: () => void }) {
  const { container } = useDockerHermes();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const down = state === 'down';
  return (
    <div className="grid flex-1 animate-fade place-items-center p-10">
      <div className="flex flex-col items-center gap-6 text-center">
        <div className="relative grid size-28 place-items-center">
          {!down && (
            <>
              <span className="hermes-ring absolute inset-0 rounded-full border border-accent/60" />
              <span className="hermes-ring late absolute inset-0 rounded-full border border-accent/60" />
            </>
          )}
          <img
            src="/hermes.png"
            alt=""
            className={`relative size-28 rounded-full bg-white object-cover p-2 shadow-[0_0_40px_-8px_var(--color-accent)] ${
              down ? 'opacity-40 grayscale' : 'hermes-breathe'
            }`}
          />
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-[15px] font-medium">
            {down && 'Hermes is stopped'}
            {state === 'starting' && 'Hermes is starting'}
            {(state === null || state === 'ready') && 'Looking for Hermes'}
          </p>
          <p className="text-[13px] text-muted">
            {down
              ? 'Start its container to chat with it, see its dashboard and what it does.'
              : 'Its gateway gets ready. The tabs open as soon as it answers.'}
          </p>
        </div>
        {down ? (
          <button
            type="button"
            disabled={busy || !container}
            onClick={() => {
              if (!container) return;
              setBusy(true);
              setError(null);
              dockerAction('container', container, 'start').then(
                () => {
                  setBusy(false);
                  onStarted();
                },
                (e: unknown) => {
                  setBusy(false);
                  setError(errorMessage(e));
                },
              );
            }}
            className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
          >
            <Play className="size-3.5" /> {busy ? 'Starting…' : 'Start Hermes'}
          </button>
        ) : (
          <div className="h-0.5 w-40 overflow-hidden rounded-full bg-hover">
            <div className="h-full w-1/3 animate-[ava-slide_1.1s_ease-in-out_infinite] rounded-full bg-accent motion-reduce:animate-none" />
          </div>
        )}
        {error && <p className="text-[13px] text-danger">{error}</p>}
      </div>
    </div>
  );
}

/** Why a tab has nothing to show: no Hermes, one in a folder, or one stopped. */
function Missing({
  installs,
  install,
  what,
}: {
  installs: HermesInstall[] | null;
  install?: HermesInstall;
  what: string;
}) {
  let text = `Hermes is stopped: start its container to see ${what}.`;
  if (!installs) return <SkeletonList rows={4} label="Looking for Hermes" />;
  if (!install) text = 'Install Hermes from the Configuration tab first.';
  else if (!install.id.startsWith('docker:')) text = `AVA shows ${what} for a Hermes in Docker; this one is a folder.`;
  return (
    <div className="grid flex-1 place-items-center p-10">
      <p className="max-w-md text-center text-muted">{text}</p>
    </div>
  );
}

/** A tab that fills the page below the title bar. */
function Full({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 animate-enter flex-col gap-3 p-3">{children}</div>;
}

/** Talk to Hermes: its own chat in a terminal, and its past conversations to pick one up again. */
export function HermesChat() {
  const { installs, install, container } = useDockerHermes();
  const [session, setSession] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  if (!container || !install?.running) return <Missing installs={installs} install={install} what="its chat" />;
  const command = [
    'docker',
    'exec',
    '-it',
    '-u',
    'hermes',
    '-e',
    'HOME=/opt/data',
    '-e',
    'TERM=xterm-256color',
    '-e',
    'COLORTERM=truecolor',
    container,
    'hermes',
    'chat',
    ...(session ? ['--resume', session] : []),
  ];
  return (
    <Full>
      <div className="flex min-h-0 flex-1 gap-3">
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-xl border border-border bg-panel">
          <TerminalPane
            key={`${container}:${session ?? 'new'}:${round}`}
            projectId=""
            command={command}
            agent={null}
            dir={null}
            visible
            onTitle={() => {}}
          />
        </div>
        <aside className="flex w-72 shrink-0 flex-col gap-2 overflow-y-auto">
          <button
            type="button"
            onClick={() => {
              setSession(null);
              setRound((r) => r + 1);
            }}
            className="flex h-8 items-center justify-center gap-1.5 rounded-md border border-border text-[13px] hover:border-border-strong"
          >
            <Plus className="size-3.5" /> New chat
          </button>
          <PastChats install={install.id} current={session} onPick={setSession} />
        </aside>
      </div>
    </Full>
  );
}

function PastChats({
  install,
  current,
  onPick,
}: {
  install: string;
  current: string | null;
  onPick: (id: string) => void;
}) {
  const [sessions, setSessions] = useState<HermesSession[] | null>(() => peek(`hermes.sessions:${install}`));
  useEffect(() => {
    void api.hermesSessions(install).then(
      (list) => setSessions(keep(`hermes.sessions:${install}`, list)),
      () => setSessions([]),
    );
  }, [install]);
  if (!sessions) return <SkeletonList dense rows={6} label="Reading Hermes's conversations" />;
  if (sessions.length === 0) return <p className="px-1 text-[13px] text-muted">No conversation yet.</p>;
  return (
    <ul className="flex flex-col gap-0.5">
      {sessions.map((s) => (
        <li key={s.id}>
          <button
            type="button"
            aria-pressed={current === s.id}
            onClick={() => onPick(s.id)}
            className="flex w-full flex-col rounded-md px-2 py-1.5 text-left hover:bg-hover aria-pressed:bg-hover"
          >
            <span className="truncate text-[13px]">{s.title || 'Untitled'}</span>
            <span className="text-xs text-faint">
              {s.source} · {formatAgo(s.lastActivity)} · {s.messages} messages
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const DASHBOARD = 'browser-hermes-webapp';

/**
 * Hermes's Webapp (its dashboard), edge to edge: no bar, AVA signs it in on its sign-in page. A container on the old
 * dashboard is moved to it first.
 */
export function HermesDashboard() {
  const { installs, install, container, reload } = useDockerHermes();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tries = useRef(0);
  const id = install?.id;
  useEffect(() => {
    if (!id) return;
    const stop = onBrowserEvent((event) => {
      if (event.label !== DASHBOARD || event.kind !== 'url' || event.loading) return;
      if (!new URL(event.url).pathname.startsWith('/login')) {
        tries.current = 0;
        return;
      }
      // Twice at most: a wrong password stays on the page rather than loop.
      if (tries.current >= 2) return;
      tries.current += 1;
      api.hermesDashboardSignIn(id, DASHBOARD).catch((e: unknown) => setError(errorMessage(e)));
    });
    return () => void stop.then((f) => f());
  }, [id]);
  if (!container || !install?.running) return <Missing installs={installs} install={install} what="its dashboard" />;
  if (install.webapp) {
    return (
      <div className="relative flex min-h-0 flex-1">
        <BrowserPane
          label={DASHBOARD}
          url={install.webapp}
          visible
          bare
          onDescribe={() => {}}
          onNewTab={(next) => void openUrl(next)}
        />
        {error && (
          <p className="absolute right-3 bottom-3 rounded-md bg-panel px-3 py-2 text-[13px] text-danger shadow">
            {error}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="grid flex-1 place-items-center p-10">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <p className="text-muted">
          {install.oldDashboard
            ? 'Hermes still runs its old dashboard, which it replaced by the Webapp. Setting it up for AVA moves it, on the same port.'
            : 'Hermes’s dashboard is not published on this Mac. Setting it up for AVA publishes its Webapp.'}
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            api.hermesSetUp(install.id).then(
              () => {
                setBusy(false);
                reload();
              },
              (e: unknown) => {
                setBusy(false);
                setError(errorMessage(e));
              },
            );
          }}
          className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
        >
          <Wrench className="size-3.5" /> {busy ? 'Setting Hermes up, it restarts…' : 'Set up for AVA'}
        </button>
        {error && <p className="text-danger">{error}</p>}
      </div>
    </div>
  );
}

/** Hermes's logs as they are written: its agent, its gateway and its errors. */
export function HermesLogs() {
  const { installs, install, container } = useDockerHermes();
  const [round, setRound] = useState(0);
  if (!container || !install?.running) return <Missing installs={installs} install={install} what="its logs" />;
  return (
    <Full>
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <span className="font-mono text-xs">agent.log · gateway.log · errors.log</span>
        <button
          type="button"
          onClick={() => setRound((r) => r + 1)}
          className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-foreground"
        >
          <RotateCw className="size-3.5" /> Reload
        </button>
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-panel">
        <TerminalPane
          key={`${container}:${round}`}
          projectId=""
          command={[
            'docker',
            'exec',
            container,
            'tail',
            '-n',
            '300',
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
    </Full>
  );
}

/** What Hermes does on its own, on a schedule: its cron jobs, to pause, resume, run now, remove or add. */
export function HermesAutomations() {
  const { installs, install, container } = useDockerHermes();
  const id = install?.id ?? '';
  const [jobs, setJobs] = useState<HermesCronJob[] | null>(() => peek(`hermes.cron:${id}`));
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    if (!id.startsWith('docker:')) return;
    void api.hermesCron(id).then(
      (list) => setJobs(keep(`hermes.cron:${id}`, list)),
      (e: unknown) => setError(errorMessage(e)),
    );
  }, [id]);
  useEffect(load, [load]);
  if (!container) return <Missing installs={installs} install={install} what="its automations" />;

  async function act(job: HermesCronJob, action: 'pause' | 'resume' | 'run' | 'remove') {
    if (action === 'remove' && !window.confirm(`Remove “${job.name || job.id}”?`)) return;
    setError(null);
    try {
      await api.hermesCronAction(id, job.id, action);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="@container min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-6 px-10 py-10">
        <header className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="text-xl font-semibold tracking-[-0.015em]">Automations</h1>
            <p className="text-muted">What Hermes does on its own, on a schedule, and where it sends the result.</p>
          </div>
          <button
            type="button"
            onClick={() => setAdding((a) => !a)}
            className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-on-accent hover:bg-accent-hover"
          >
            <Plus className="size-3.5" /> New automation
          </button>
        </header>
        {adding && (
          <NewAutomation
            install={id}
            onDone={() => {
              setAdding(false);
              load();
            }}
          />
        )}
        {error && <p className="text-danger">{error}</p>}
        {!jobs && <SkeletonList rows={3} label="Reading Hermes's automations" />}
        {jobs?.length === 0 && <p className="text-muted">No automation yet.</p>}
        <ul className="flex flex-col gap-3">
          {jobs?.map((job) => (
            <li key={job.id} className="flex flex-col gap-2 rounded-xl border border-border bg-panel/60 p-4">
              <div className="flex items-center gap-2">
                <span
                  className={`size-1.5 rounded-full ${job.enabled && job.state !== 'paused' ? 'bg-success' : 'bg-faint'}`}
                />
                <span className="font-medium">{job.name || job.id}</span>
                <span className="font-mono text-xs text-faint">{job.schedule}</span>
                <span className="ml-auto flex items-center gap-1">
                  <IconAction label="Run now" onClick={() => void act(job, 'run')}>
                    <Play className="size-3.5" />
                  </IconAction>
                  {job.enabled && job.state !== 'paused' ? (
                    <IconAction label="Pause" onClick={() => void act(job, 'pause')}>
                      <Pause className="size-3.5" />
                    </IconAction>
                  ) : (
                    <IconAction label="Resume" onClick={() => void act(job, 'resume')}>
                      <RotateCw className="size-3.5" />
                    </IconAction>
                  )}
                  <IconAction label="Remove" onClick={() => void act(job, 'remove')}>
                    <Trash2 className="size-3.5" />
                  </IconAction>
                </span>
              </div>
              <p className="line-clamp-3 text-[13px] text-muted">{job.prompt}</p>
              <p className="flex flex-wrap gap-x-3 text-xs text-faint">
                <span>to {job.deliver || 'local'}</span>
                {job.nextRun && <span>next {new Date(job.nextRun).toLocaleString()}</span>}
                <span>
                  {job.lastRun
                    ? `last ${formatAgo(Date.parse(job.lastRun) / 1000)}${job.lastStatus ? ` · ${job.lastStatus}` : ''}`
                    : 'never run'}
                </span>
                {job.skills.length > 0 && <span>skills {job.skills.join(', ')}</span>}
              </p>
              {job.lastError && <p className="text-xs text-danger">{job.lastError}</p>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function IconAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-7 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground"
    >
      {children}
    </button>
  );
}

const DELIVERIES = ['local', 'telegram', 'discord'];

function NewAutomation({ install, onDone }: { install: string; onDone: () => void }) {
  const [name, setName] = useState('');
  const [schedule, setSchedule] = useState('');
  const [prompt, setPrompt] = useState('');
  const [deliver, setDeliver] = useState('local');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function create() {
    setBusy(true);
    setError(null);
    try {
      await api.hermesCronCreate(install, name, schedule, prompt, deliver);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  }
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-panel/60 p-4">
      <div className="grid gap-2 @xl:grid-cols-3">
        <Input
          aria-label="Name"
          placeholder="Name, e.g. Morning brief"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          aria-label="When"
          placeholder="When: 0 8 * * 1-5, every 2h, 30m"
          value={schedule}
          onChange={(e) => setSchedule(e.target.value)}
          className="font-mono text-xs"
        />
        <select
          aria-label="Send the result to"
          value={deliver}
          onChange={(e) => setDeliver(e.target.value)}
          className="h-8 rounded-md border border-border bg-panel px-2 text-[13px]"
        >
          {DELIVERIES.map((d) => (
            <option key={d} value={d}>
              {d === 'local' ? 'Keep it in Hermes' : `Send to ${d}`}
            </option>
          ))}
        </select>
      </div>
      <div className="min-h-24 rounded-md border border-border px-3 py-2">
        <MarkdownEditor
          label="What Hermes does"
          placeholder="What Hermes does each time: self-contained, it starts from scratch."
          value=""
          onChange={setPrompt}
        />
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={busy || !schedule.trim() || !prompt.trim()}
          onClick={() => void create()}
          className="h-8 rounded-md bg-accent px-3 text-[13px] font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
        >
          {busy ? 'Scheduling…' : 'Schedule'}
        </button>
        {error && <p className="text-[13px] text-danger">{error}</p>}
      </div>
    </section>
  );
}

/** A project's MCP server as an entry Hermes can take: values stay `${NAME}`, to set in Hermes's `.env`. */
function toEntry(server: McpServer): Record<string, unknown> {
  const placeholders = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, `\${${k}}`]));
  const entry: Record<string, unknown> = server.url
    ? { url: server.url }
    : { command: server.command ?? '', args: server.args };
  if (server.env.length > 0) entry.env = placeholders(server.env);
  if (server.headers.length > 0) entry.headers = placeholders(server.headers);
  return entry;
}

/** `sentry_mcp` → `Sentry`, `googlecalendar` → `Googlecalendar`. */
function appName(id: string) {
  const name = id.replace(/_mcp$/, '').replaceAll('_', ' ');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * What Hermes reaches beyond AVA: its MCP servers, shared both ways with the projects (a project's `.mcp.json` is
 * what its agents get), and the apps it uses through Nous Portal, connected in a terminal (they open a browser).
 */
export function HermesIntegrations({ projects }: { projects: Project[] }) {
  const { installs, install, container } = useDockerHermes();
  const id = install?.id ?? '';
  const [servers, setServers] = useState<HermesMcp[] | null>(() => peek(`hermes.mcp:${id}`));
  const [inProjects, setInProjects] = useState<{ project: Project; server: McpServer }[] | null>(null);
  const [apps, setApps] = useState<HermesApp[] | null>(() => peek(`hermes.apps:${id}`));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<{ title: string; args: string[] } | null>(null);
  const [query, setQuery] = useState('');

  const loadServers = useCallback(() => {
    if (!id.startsWith('docker:')) return;
    void api.hermesMcp(id).then(
      (list) => setServers(keep(`hermes.mcp:${id}`, list)),
      (e: unknown) => setError(errorMessage(e)),
    );
  }, [id]);
  const loadApps = useCallback(() => {
    if (!id.startsWith('docker:')) return;
    void api.hermesApps(id).then(
      (list) => setApps(keep(`hermes.apps:${id}`, list)),
      () => setApps([]),
    );
  }, [id]);
  const loadProjects = useCallback(() => {
    void Promise.allSettled(
      projects.map((project) =>
        api.projectMcp(project.id).then((mcp) => mcp.servers.map((server) => ({ project, server }))),
      ),
    ).then((results) => setInProjects(results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))));
  }, [projects]);
  useEffect(loadServers, [loadServers]);
  useEffect(loadApps, [loadApps]);
  useEffect(loadProjects, [loadProjects]);

  const fromProjects = useMemo(() => {
    const names = new Set(servers?.map((s) => s.name));
    const seen = new Set<string>();
    return (inProjects ?? []).filter(({ server }) => {
      if (names.has(server.name) || seen.has(server.name)) return false;
      seen.add(server.name);
      return true;
    });
  }, [servers, inProjects]);

  if (!container) return <Missing installs={installs} install={install} what="its integrations" />;

  async function run(action: () => Promise<unknown>, done: string) {
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const shown = (apps ?? [])
    .filter((a) => `${a.id} ${appName(a.id)}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(b.connected) - Number(a.connected) || a.id.localeCompare(b.id));

  return (
    <div className="@container min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-8 px-10 py-10">
        <header className="flex flex-col">
          <h1 className="text-xl font-semibold tracking-[-0.015em]">Integrations</h1>
          <p className="text-muted">What Hermes reaches beyond AVA, and what it shares with your projects’ agents.</p>
        </header>
        {error && <p className="text-danger">{error}</p>}
        {notice && <p className="text-[13px] text-muted">{notice}</p>}

        <section className="flex flex-col gap-3">
          <div className="flex flex-col">
            <h2 className="font-medium">MCP servers</h2>
            <p className="text-[13px] text-muted">
              Hermes’s own servers. Share one with a project and its agents get it too, in its <code>.mcp.json</code>.
            </p>
          </div>
          {!servers && <SkeletonList rows={2} label="Reading Hermes's MCP servers" />}
          {servers?.length === 0 && <p className="text-[13px] text-muted">Hermes has no MCP server yet.</p>}
          <ul className="flex flex-col gap-2">
            {servers?.map((server) => {
              const sharedWith = (inProjects ?? []).filter((p) => p.server.name === server.name).map((p) => p.project);
              return (
                <li key={server.name} className="flex flex-col gap-2 rounded-xl border border-border bg-panel/60 p-4">
                  <div className="flex items-center gap-2">
                    <span className={`size-1.5 rounded-full ${server.enabled ? 'bg-success' : 'bg-faint'}`} />
                    <span className="font-medium">{server.name}</span>
                    <span className="min-w-0 truncate font-mono text-xs text-faint">
                      {server.url ?? [server.command, ...server.args].join(' ')}
                    </span>
                    <span className="ml-auto flex shrink-0 items-center gap-1">
                      <select
                        aria-label={`Share ${server.name} with a project`}
                        value=""
                        onChange={(e) => {
                          const project = projects.find((p) => p.id === e.target.value);
                          if (!project) return;
                          void run(async () => {
                            const entry = await api.hermesMcpEntry(id, server.name);
                            await api.addMcp(project.id, server.name, entry);
                            loadProjects();
                          }, `${server.name} is now in ${project.name}’s .mcp.json.`);
                        }}
                        className="h-7 rounded-md border border-border bg-panel px-2 text-[13px] text-muted hover:border-border-strong"
                      >
                        <option value="">Share with…</option>
                        {projects
                          .filter((p) => !sharedWith.some((s) => s.id === p.id))
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                      <IconAction
                        label="Remove from Hermes"
                        onClick={() => {
                          if (!window.confirm(`Take ${server.name} away from Hermes? It restarts.`)) return;
                          void run(async () => {
                            await api.hermesMcpRemove(id, server.name);
                            loadServers();
                          }, `${server.name} removed. Hermes restarts.`);
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </IconAction>
                    </span>
                  </div>
                  {(sharedWith.length > 0 || server.env.length + server.headers.length > 0) && (
                    <p className="flex flex-wrap gap-x-3 text-xs text-faint">
                      {sharedWith.length > 0 && (
                        <span className="flex items-center gap-1">
                          <Share2 className="size-3" /> {sharedWith.map((p) => p.name).join(', ')}
                        </span>
                      )}
                      {server.env.length + server.headers.length > 0 && (
                        <span>{[...server.env, ...server.headers].join(', ')} stay in Hermes</span>
                      )}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {fromProjects.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-[13px] text-muted">From your projects, not yet Hermes’s:</p>
              <ul className="flex flex-wrap gap-2">
                {fromProjects.map(({ project, server }) => (
                  <li key={server.name}>
                    <button
                      type="button"
                      onClick={() =>
                        void run(
                          async () => {
                            await api.hermesMcpAdd(id, server.name, toEntry(server));
                            loadServers();
                          },
                          server.env.length + server.headers.length > 0
                            ? `${server.name} given to Hermes, which restarts. Set ${[...server.env, ...server.headers].join(', ')} in its .env.`
                            : `${server.name} given to Hermes, which restarts.`,
                        )
                      }
                      className="flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-[13px] hover:border-border-strong"
                    >
                      <Plus className="size-3.5" /> {server.name}
                      <span className="text-xs text-faint">{project.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <div className="flex items-end gap-3">
            <div className="flex min-w-0 flex-1 flex-col">
              <h2 className="font-medium">Apps</h2>
              <p className="text-[13px] text-muted">
                Gmail, Linear, Notion and the others Hermes reaches through Nous Portal. Connecting one opens your
                browser to sign in.
              </p>
            </div>
            <label className="flex h-7 w-48 items-center gap-1.5 rounded-md border border-border px-2 focus-within:border-border-strong">
              <Search className="size-3.5 text-faint" />
              <input
                aria-label="Search apps"
                placeholder="Search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
              />
            </label>
          </div>
          {terminal && (
            <div className="flex h-72 flex-col overflow-hidden rounded-xl border border-border bg-panel">
              <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 text-[13px] text-muted">
                {terminal.title}
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => {
                    setTerminal(null);
                    loadApps();
                  }}
                  className="ml-auto grid size-6 place-items-center rounded hover:bg-hover hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </div>
              <TerminalPane
                key={terminal.args.join(' ')}
                projectId=""
                command={[
                  'docker',
                  'exec',
                  '-it',
                  '-u',
                  'hermes',
                  '-e',
                  'HOME=/opt/data',
                  '-e',
                  'TERM=xterm-256color',
                  container,
                  'hermes',
                  'connectors',
                  ...terminal.args,
                ]}
                agent={null}
                dir={null}
                visible
                onTitle={() => {}}
              />
            </div>
          )}
          {!apps && <SkeletonList rows={3} label="Reading Hermes's apps" />}
          {apps?.length === 0 && (
            <p className="text-[13px] text-muted">Hermes lists no app: sign it in to Nous Portal.</p>
          )}
          <ul className="grid gap-2 @xl:grid-cols-2 @3xl:grid-cols-3">
            {shown.map((app) => (
              <li
                key={app.id}
                className="group flex h-10 items-center gap-2 rounded-lg border border-border bg-panel/60 px-3"
              >
                <span className={`size-1.5 shrink-0 rounded-full ${app.connected ? 'bg-success' : 'bg-faint/60'}`} />
                <span className="min-w-0 flex-1 truncate text-[13px]">{appName(app.id)}</span>
                {app.connected ? (
                  <button
                    type="button"
                    onClick={() =>
                      setTerminal({ title: `Disconnecting ${appName(app.id)}`, args: ['disconnect', app.id] })
                    }
                    className="text-xs text-muted opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100"
                  >
                    Disconnect
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setTerminal({ title: `Connecting ${appName(app.id)}`, args: ['connect', app.id] })}
                    className="text-xs text-accent opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    Connect
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
