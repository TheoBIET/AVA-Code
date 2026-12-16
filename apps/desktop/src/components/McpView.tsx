import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  CaretRightIcon,
  InfoIcon,
  KeyIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  ShieldCheckIcon,
  ShieldSlashIcon,
  ShieldWarningIcon,
  XIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useState } from 'react';

import {
  type McpFinding,
  type McpHit,
  type McpServer,
  type Project,
  type ProjectMcp,
  api as backend,
  errorMessage,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { shortPath } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import type { ProjectActions } from '@/lib/useProjects';

import { BoardsMcpCard } from './BoardsMcpCard';
import { IntegrationServersBlock } from './IntegrationServers';
import { McpLogo, logoDomain } from './McpLogo';
import { McpSharingBlock } from './McpSharing';
import { useOverlay } from './Overlay';
import { SkeletonList } from './Skeleton';
import { Tabs } from './Tabs';
import { Button, IconButton, Input } from './ui';

type Props = { project: Project; actions: ProjectActions };

const FILE = '.mcp.json';

/**
 * The project's MCP servers, as its folder's `.mcp.json` declares them, each checked by AVA for what can go wrong
 * (secrets in the file, unpinned packages, plain HTTP…). The official MCP Registry is searched in a side panel;
 * adding writes the server into `.mcp.json` with `${VARIABLES}` in place of secrets, so the file can be committed.
 */
export function McpView({ project, actions }: Props) {
  const cacheKey = `mcp:${project.id}`;
  const [mcp, setMcp] = useState<ProjectMcp | null>(() => peek(cacheKey));
  const [error, setError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const { openMenu, confirm } = useOverlay();

  const load = useCallback(async () => {
    try {
      setMcp(keep(cacheKey, await backend.projectMcp(project.id)));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [project.id, cacheKey]);

  useEffect(() => {
    setMcp(peek(cacheKey));
    void load();
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load, project.path, cacheKey]);

  /** Changes `.mcp.json`, then reads it again; a failure says why in a toast, with Retry. */
  async function run(error: string, task: () => Promise<void>, guess?: (servers: McpServer[]) => McpServer[]) {
    const before = mcp;
    await optimistic({
      apply: () => {
        if (guess) setMcp((m) => m && { ...m, servers: guess(m.servers) });
      },
      call: task,
      rollback: () => setMcp(before),
      error,
    });
    await load();
  }

  async function remove(server: McpServer) {
    const ok = await confirm({
      title: `Remove ${server.name}?`,
      body: `It is taken out of ${FILE}. Agents stop starting it in this project.`,
      confirmLabel: 'Remove server',
      danger: true,
    });
    // Optimistic: the server leaves the list at once.
    if (ok) {
      await run(
        'Couldn’t remove the server',
        () => backend.removeMcp(project.id, server.name),
        (servers) => servers.filter((s) => s.name !== server.name),
      );
    }
  }

  const installed = new Set(mcp?.servers.map((s) => s.name) ?? []);
  const current = mcp?.servers.find((s) => s.name === open) ?? null;
  const canEdit = project.path !== null;

  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-10 py-8">
          {current ? (
            <InstalledServer
              server={current}
              canEdit={canEdit}
              onBack={() => setOpen(null)}
              onOpenFile={() => void backend.openInEditor(project.id, FILE)}
              onRemove={() => void remove(current).then(() => setOpen(null))}
            />
          ) : (
            <>
              <BoardsMcpCard />
              <IntegrationServersBlock project={project} onChanged={() => void load()} />
              <header className="flex items-start gap-3 pt-2">
                <div className="flex min-w-0 flex-col gap-1">
                  <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
                    This project’s servers
                    {mcp && <span className="font-normal text-muted tabular-nums">{mcp.servers.length}</span>}
                  </h2>
                  <Source project={project} mcp={mcp} onPick={() => void actions.pickProjectPath(project.id)} />
                </div>
                <div className="ml-auto flex shrink-0 gap-2">
                  <IconButton label={`Read ${FILE} again`} onClick={() => void load()}>
                    <ArrowClockwiseIcon className="size-4" />
                  </IconButton>
                  <Button variant={browsing ? 'secondary' : 'primary'} onClick={() => setBrowsing((b) => !b)}>
                    <MagnifyingGlassIcon className="size-3.5" /> Browse the registry
                  </Button>
                </div>
              </header>

              {error && <p className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-danger">{error}</p>}
              {mcp?.error && <p className="text-muted">{mcp.error}</p>}
              {mcp === null && !error && <SkeletonList framed label={`Reading ${FILE}`} />}

              {mcp && mcp.servers.length === 0 && (
                <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border px-5 py-6">
                  <p className="max-w-[60ch] text-muted">
                    {canEdit
                      ? `No MCP servers yet. They give Claude Code and other agents tools: a browser, GitHub or GitLab, a database, your issue tracker. Listed in ${FILE}, they are shared with everyone who works on the project.`
                      : 'Choose the project’s folder to see its MCP servers and add new ones.'}
                  </p>
                  {canEdit ? (
                    <Button onClick={() => setBrowsing(true)}>
                      <PlusIcon className="size-3.5" /> Add a server
                    </Button>
                  ) : (
                    <Button onClick={() => void actions.pickProjectPath(project.id)}>Choose folder</Button>
                  )}
                </div>
              )}

              {mcp && mcp.servers.length > 0 && (
                <ul className="stagger grid gap-3 sm:grid-cols-2">
                  {mcp.servers.map((server) => {
                    return (
                      <li key={server.name}>
                        <ServerCard
                          server={server}
                          onOpen={() => setOpen(server.name)}
                          onContextMenu={(e) =>
                            openMenu(e, [
                              {
                                label: `Open ${FILE}`,
                                disabled: !canEdit,
                                onSelect: () => void backend.openInEditor(project.id, FILE),
                              },
                              {
                                label: 'Copy its configuration',
                                onSelect: () =>
                                  void navigator.clipboard.writeText(
                                    JSON.stringify({ [server.name]: server.config }, null, 2),
                                  ),
                              },
                              { label: 'Copy name', onSelect: () => void navigator.clipboard.writeText(server.name) },
                              'separator',
                              {
                                label: 'Remove…',
                                danger: true,
                                disabled: !canEdit,
                                onSelect: () => void remove(server),
                              },
                            ])
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
              {canEdit && mcp && mcp.servers.length > 0 && <McpSharingBlock project={project} />}
            </>
          )}
        </div>
      </div>

      {browsing && (
        <BrowsePanel
          installed={installed}
          canAdd={canEdit}
          onAdd={(key, config) => run('Couldn’t add the server', () => backend.addMcp(project.id, key, config))}
          onPickFolder={() => void actions.pickProjectPath(project.id)}
          onClose={() => setBrowsing(false)}
        />
      )}
    </div>
  );
}

function Source({ project, mcp, onPick }: { project: Project; mcp: ProjectMcp | null; onPick: () => void }) {
  if (project.path) {
    return (
      <p className="truncate font-mono text-xs text-muted" title={project.path}>
        {shortPath(project.path)}/{FILE}
      </p>
    );
  }
  return (
    <p className="text-muted">
      {mcp?.from === 'github' && mcp.repo ? `Read from ${mcp.repo.path} on GitHub. ` : 'No folder yet. '}
      <button type="button" onClick={onPick} className="text-foreground hover:underline">
        Choose the project’s folder
      </button>{' '}
      to add servers.
    </p>
  );
}

/** How a server starts, in one line: its command or its URL. */
function launchLine(server: Pick<McpServer, 'command' | 'args' | 'url'>): string {
  if (server.url) return server.url;
  return [server.command, ...server.args].filter(Boolean).join(' ');
}

/** A server of the project, as a card: its logo, how it starts, the check's verdict. */
function ServerCard({
  server,
  onOpen,
  onContextMenu,
}: {
  server: McpServer;
  onOpen: () => void;
  onContextMenu: (event: MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      onContextMenu={onContextMenu}
      className="flex h-full w-full flex-col gap-3 rounded-lg border border-border bg-panel p-3.5 text-left transition-colors duration-100 hover:border-border-strong hover:bg-hover/40"
    >
      <span className="flex items-center gap-3">
        <McpLogo name={server.name} domain={logoDomain([server.name, server.command, ...server.args], server.url)} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{server.name}</span>
          <span className="text-xs text-muted">{server.url ? 'Remote' : `Local · ${server.command ?? 'command'}`}</span>
        </span>
        <CaretRightIcon className="size-4 shrink-0 text-faint" />
      </span>
      <span className="truncate font-mono text-[11.5px] text-muted">{launchLine(server)}</span>
      <span className="mt-auto flex items-center gap-2">
        <Verdict findings={server.findings} />
        {server.env.length + server.headers.length > 0 && (
          <span className="flex items-center gap-1 text-xs text-muted">
            <KeyIcon className="size-3.5" /> {server.env.length + server.headers.length}
          </span>
        )}
      </span>
    </button>
  );
}

/** One server of the project, on a page of its own (as Orca shows them): how it starts, what it needs, the check. */
function InstalledServer({
  server,
  canEdit,
  onBack,
  onOpenFile,
  onRemove,
}: {
  server: McpServer;
  canEdit: boolean;
  onBack: () => void;
  onOpenFile: () => void;
  onRemove: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const rows: [string, ReactNode][] = server.url
    ? [
        ['Transport', server.transport.toUpperCase()],
        [
          'Address',
          <code key="url" className="font-mono text-xs break-all">
            {server.url}
          </code>,
        ],
      ]
    : [
        ['Transport', 'stdio, started by the agent'],
        [
          'Command',
          <code key="command" className="font-mono text-xs">
            {server.command}
          </code>,
        ],
        ...(server.args.length > 0
          ? [
              [
                'Arguments',
                <code key="args" className="font-mono text-xs break-all">
                  {server.args.join(' ')}
                </code>,
              ] as [string, ReactNode],
            ]
          : []),
      ];
  return (
    <div className="flex animate-enter flex-col gap-7">
      <button
        type="button"
        onClick={onBack}
        className="-ml-1 flex items-center gap-1 self-start rounded px-1 text-[13px] text-muted hover:text-foreground"
      >
        <CaretRightIcon className="size-3.5 rotate-180" /> This project’s servers
      </button>

      <header className="flex items-start gap-4">
        <McpLogo
          name={server.name}
          domain={logoDomain([server.name, server.command, ...server.args], server.url)}
          className="size-14 rounded-[16px] text-xl"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="truncate text-[20px] font-semibold tracking-[-0.02em]">{server.name}</h2>
          <p className="truncate font-mono text-xs text-muted">{launchLine(server)}</p>
          <div className="mt-1">
            <Verdict findings={server.findings} />
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              void navigator.clipboard.writeText(JSON.stringify({ [server.name]: server.config }, null, 2));
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            }}
          >
            {copied ? 'Copied' : 'Copy configuration'}
          </Button>
          <IconButton label={`Open ${FILE}`} disabled={!canEdit} onClick={onOpenFile}>
            <ArrowSquareOutIcon className="size-4" />
          </IconButton>
        </div>
      </header>

      <section className="flex flex-col gap-2">
        <h3 className="font-medium">How it starts</h3>
        <dl className="divide-y divide-border rounded-lg border border-border">
          {rows.map(([label, value]) => (
            <div key={label} className="flex gap-4 px-3.5 py-2.5">
              <dt className="w-28 shrink-0 text-muted">{label}</dt>
              <dd className="min-w-0 flex-1">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted">
          Claude Code starts it in this project from {FILE}, after asking once to trust the file.
        </p>
      </section>

      {(server.env.length > 0 || server.headers.length > 0) && (
        <section className="flex flex-col gap-2">
          <h3 className="font-medium">Variables and headers</h3>
          <p className="text-xs text-muted">Names only: their values stay in your shell, never in the page.</p>
          <ul className="flex flex-wrap gap-1.5">
            {[...server.env, ...server.headers].map((name) => (
              <li key={name} className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1">
                <KeyIcon className="size-3.5 text-faint" />
                <code className="font-mono text-xs">{name}</code>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-2">
        <h3 className="font-medium">Check</h3>
        <Findings findings={server.findings} />
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-medium">Configuration</h3>
        <Config value={{ [server.name]: server.config }} />
      </section>

      {canEdit && (
        <div className="border-t border-border pt-5">
          <Button variant="danger" onClick={onRemove}>
            Remove from the project
          </Button>
        </div>
      )}
    </div>
  );
}

function Config({ value }: { value: unknown }) {
  return (
    <pre className="overflow-x-auto rounded-md border border-border bg-panel px-3 py-2 font-mono text-[11.5px] leading-relaxed text-muted">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

function BrowsePanel({
  installed,
  canAdd,
  onAdd,
  onPickFolder,
  onClose,
}: {
  installed: ReadonlySet<string>;
  canAdd: boolean;
  onAdd: (key: string, config: unknown) => Promise<void>;
  onPickFolder: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<McpHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<McpHit | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      backend
        .searchMcp(q)
        .then((found) => {
          if (!live) return;
          setHits(found);
          setError(null);
        })
        .catch((e: unknown) => live && setError(errorMessage(e)));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  return (
    <aside
      aria-label="Browse the MCP Registry"
      className="flex w-[420px] shrink-0 animate-slide-in flex-col border-l border-border"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {picked ? (
          <Button variant="ghost" className="-ml-1" onClick={() => setPicked(null)}>
            <CaretRightIcon className="size-3.5 rotate-180" /> Results
          </Button>
        ) : (
          <span className="font-medium">MCP Registry</span>
        )}
        <IconButton label="Close" className="ml-auto" onClick={onClose}>
          <XIcon className="size-4" />
        </IconButton>
      </div>

      {picked ? (
        <ServerDetail
          key={picked.id}
          hit={picked}
          installed={installed}
          canAdd={canAdd}
          onAdd={onAdd}
          onPickFolder={onPickFolder}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="p-3">
            <div className="relative">
              <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
              <Input
                autoFocus
                aria-label="Search MCP servers"
                placeholder="Search MCP servers"
                className="w-full pl-8"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
            {error && <p className="px-2 text-danger">{error}</p>}
            {hits === null && (
              <div className="flex flex-col gap-3 px-2 pt-1">
                <p className="text-muted">Try</p>
                <div className="flex flex-wrap gap-1.5">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setQuery(s)}
                      className="rounded-md border border-border px-2 py-1 text-xs text-muted transition-colors duration-100 hover:border-border-strong hover:text-foreground"
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-faint">
                  The official registry of MCP servers. Anyone can publish there: read the check before adding one.
                </p>
              </div>
            )}
            {hits?.length === 0 && <p className="px-2 text-muted">No server matches “{query.trim()}”.</p>}
            {hits && hits.length > 0 && (
              <ul className="flex flex-col">
                {hits.map((hit) => (
                  <li key={hit.id}>
                    <button
                      type="button"
                      onClick={() => setPicked(hit)}
                      className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors duration-100 hover:bg-hover"
                    >
                      <McpLogo
                        name={hit.title}
                        domain={logoDomain([hit.id, hit.title], hit.website)}
                        className="size-8 rounded-[9px] text-xs"
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{hit.title}</span>
                        <span className="truncate text-xs text-muted">{hit.description || hit.id}</span>
                      </span>
                      {hit.options.some((o) => installed.has(o.key)) ? (
                        <span className="text-xs text-muted">Installed</span>
                      ) : (
                        <span className="shrink-0 text-xs text-faint">
                          {hit.options.map((o) => o.label).join(' · ')}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

function ServerDetail({
  hit,
  installed,
  canAdd,
  onAdd,
  onPickFolder,
}: {
  hit: McpHit;
  installed: ReadonlySet<string>;
  canAdd: boolean;
  onAdd: (key: string, config: unknown) => Promise<void>;
  onPickFolder: () => void;
}) {
  const [choice, setChoice] = useState(0);
  const option = hit.options[Math.min(choice, hit.options.length - 1)];
  if (!option) return null;
  const isInstalled = installed.has(option.key);
  const flagged = verdictOf(option.findings) === 'flagged';
  const needed = option.inputs.filter((i) => i.required || i.secret);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
      <div className="flex flex-col gap-1">
        <McpLogo
          name={hit.title}
          domain={logoDomain([hit.id, hit.title], hit.website)}
          className="mb-2 size-11 rounded-[12px] text-base"
        />
        <h3 className="text-[15px] font-semibold">{hit.title}</h3>
        <p className="font-mono text-xs text-muted">
          {hit.id} {hit.version && `· ${hit.version}`}
        </p>
        {hit.description && <p className="mt-1 text-muted">{hit.description}</p>}
        <div className="mt-1 flex gap-3 text-xs">
          {hit.repository && (
            <button
              type="button"
              className="flex items-center gap-1 text-muted hover:text-foreground"
              onClick={() => void openUrl(hit.repository ?? '')}
            >
              Source <ArrowSquareOutIcon className="size-3.5" />
            </button>
          )}
          {hit.website && (
            <button
              type="button"
              className="flex items-center gap-1 text-muted hover:text-foreground"
              onClick={() => void openUrl(hit.website ?? '')}
            >
              Website <ArrowSquareOutIcon className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {hit.options.length > 1 && (
        <Tabs
          label="How to run it"
          value={String(choice)}
          options={hit.options.map((o, i) => ({ id: String(i), label: o.label }))}
          onChange={(id) => setChoice(Number(id))}
          className="self-start"
        />
      )}

      <div className="flex flex-col gap-2">
        <div className="flex gap-2">
          {isInstalled && (
            <Button disabled>
              <ShieldCheckIcon className="size-3.5" /> Installed
            </Button>
          )}
          {!isInstalled && canAdd && (
            <Button variant={flagged ? 'secondary' : 'primary'} onClick={() => void onAdd(option.key, option.config)}>
              <PlusIcon className="size-3.5" /> {flagged ? 'Add anyway' : 'Add to project'}
            </Button>
          )}
          {!isInstalled && !canAdd && <Button onClick={onPickFolder}>Choose the project’s folder first</Button>}
        </div>
        {!isInstalled && canAdd && (
          <p className="text-xs text-muted">
            Added to {FILE} as <code className="font-mono">{option.key}</code>.
          </p>
        )}
      </div>

      {needed.length > 0 && (
        <section className="flex flex-col gap-2">
          <h4 className="font-medium">To set in your shell</h4>
          <p className="text-xs text-muted">
            {FILE} only names them, so no secret is committed. Export them before starting the agent.
          </p>
          <ul className="flex flex-col gap-1.5">
            {needed.map((input) => (
              <li key={input.name} className="flex flex-col">
                <span className="flex items-center gap-1.5 font-mono text-xs">
                  {input.secret && <KeyIcon className="size-3.5 text-faint" title="Secret" />}
                  {input.name}
                </span>
                {input.description && <span className="text-xs text-muted">{input.description}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-2">
        <h4 className="font-medium">Check</h4>
        <Findings findings={option.findings} />
      </section>

      <section className="flex flex-col gap-2">
        <h4 className="font-medium">Configuration</h4>
        <Config value={{ [option.key]: option.config }} />
      </section>
    </div>
  );
}

const SUGGESTIONS = ['github', 'playwright', 'postgres', 'linear', 'sentry', 'figma', 'notion', 'slack', 'stripe'];

type Verdict = 'clean' | 'review' | 'flagged';

const VERDICTS: Record<Verdict, { label: string; icon: typeof ShieldCheckIcon; tone: string }> = {
  clean: { label: 'Clean', icon: ShieldCheckIcon, tone: 'text-success' },
  review: { label: 'Review', icon: ShieldWarningIcon, tone: 'text-warning' },
  flagged: { label: 'Flagged', icon: ShieldSlashIcon, tone: 'text-danger' },
};

const LEVELS: Record<McpFinding['level'], { icon: typeof ShieldCheckIcon; tone: string }> = {
  danger: { icon: ShieldSlashIcon, tone: 'text-danger' },
  warn: { icon: ShieldWarningIcon, tone: 'text-warning' },
  info: { icon: InfoIcon, tone: 'text-muted' },
};

function verdictOf(findings: McpFinding[]): Verdict {
  if (findings.some((f) => f.level === 'danger')) return 'flagged';
  if (findings.some((f) => f.level === 'warn')) return 'review';
  return 'clean';
}

function Verdict({ findings }: { findings: McpFinding[] }) {
  const { label, icon: Icon, tone } = VERDICTS[verdictOf(findings)];
  return (
    <span className={`flex shrink-0 items-center gap-1 text-xs ${tone}`}>
      <Icon className="size-3.5" /> {label}
    </span>
  );
}

function Findings({ findings }: { findings: McpFinding[] }) {
  if (findings.length === 0) {
    return (
      <p className="flex items-center gap-2 text-muted">
        <ShieldCheckIcon className="size-4 text-success" /> Nothing to report: no secret in the file, a pinned version.
      </p>
    );
  }
  const order = { danger: 0, warn: 1, info: 2 };
  return (
    <ul className="flex flex-col gap-3">
      {[...findings]
        .sort((a, b) => order[a.level] - order[b.level])
        .map((f) => {
          const { icon: Icon, tone } = LEVELS[f.level];
          return (
            <li key={f.title} className="flex gap-2.5">
              <Icon className={`mt-0.5 size-4 shrink-0 ${tone}`} />
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="font-medium">{f.title}</p>
                <p className="text-muted">{f.detail}</p>
              </div>
            </li>
          );
        })}
    </ul>
  );
}
