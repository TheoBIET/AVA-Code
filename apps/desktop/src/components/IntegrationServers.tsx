import { CheckIcon, PlugIcon, XIcon } from '@getnothing/icons';
import { useCallback, useEffect, useState } from 'react';

import {
  type IntegrationServer,
  type IntegrationServers,
  type Project,
  api,
  errorMessage,
  logUiError,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { type CatalogIntegration, OPEN_PROJECT_INTEGRATIONS, useCatalog } from '@/lib/integrations';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';

import { Logo, SourceBadge, useLogos } from './IntegrationsSettings';
import { useOverlay } from './Overlay';
import { Button, IconButton } from './ui';

/** Sent when a project's integration servers change, so its MCP tab's dot follows. */
const CHANGED = 'ava-integration-servers';

/**
 * The integrations' servers and where each stands in the project's `.mcp.json`; read again on focus, when the
 * project's integrations change, and after a change made here.
 */
export function useIntegrationServers(project: Project | null) {
  const id = project?.id ?? null;
  const cacheKey = `integration-servers:${id}`;
  const [servers, setServers] = useState<IntegrationServers | null>(() => (id ? peek(cacheKey) : null));
  const load = useCallback(() => {
    if (!id) return setServers(null);
    void api.integrationServers(id).then(
      (s) => setServers(keep(cacheKey, s)),
      () => setServers({ servers: [], tracked: false }),
    );
  }, [id, cacheKey]);
  const changes = project
    ? `${project.path}|${JSON.stringify(project.integrations ?? [])}|${(project.dismissedIntegrations ?? []).join()}`
    : '';
  useEffect(() => {
    load();
    window.addEventListener('focus', load);
    window.addEventListener(CHANGED, load);
    return () => {
      window.removeEventListener('focus', load);
      window.removeEventListener(CHANGED, load);
    };
  }, [load, changes]);
  return [servers, load] as const;
}

/** Services the project's `.mcp.json` runs that are not connected in AVA. */
export function unconnected(servers: IntegrationServers | null): IntegrationServer[] {
  return servers?.servers.filter((s) => s.state.kind === 'unconnected') ?? [];
}

/**
 * Above the project's own servers: the servers of the integrations it has (its own and inherited ones), to add to
 * `.mcp.json` in a click; and a banner for each service `.mcp.json` runs that is not connected in AVA.
 */
export function IntegrationServersBlock({ project, onChanged }: { project: Project; onChanged: () => void }) {
  const [servers, load] = useIntegrationServers(project);
  const catalog = useCatalog();
  const logos = useLogos();
  const { confirm } = useOverlay();
  const [busy, setBusy] = useState<string | null>(null);

  const entry = (id: string) => catalog.find((c) => c.id === id);
  const offered = servers?.servers.filter((s) => s.state.kind !== 'unconnected') ?? [];
  const waiting = unconnected(servers);

  async function change(id: string, error: string, call: () => Promise<void>) {
    setBusy(id);
    await optimistic({ call, error });
    setBusy(null);
    load();
    onChanged();
    window.dispatchEvent(new Event(CHANGED));
  }

  async function add(server: IntegrationServer, item: CatalogIntegration) {
    let replace: string | null = null;
    if (server.state.kind === 'foreign') {
      replace = server.state.name;
      const ok = await confirm({
        title: `Use the ${item.name} integration?`,
        body: `The “${replace}” server of .mcp.json is replaced by ${item.name}’s, which uses the key connected in AVA.`,
        confirmLabel: 'Replace',
      });
      if (!ok) return;
    }
    await change(server.id, `Couldn’t add ${item.name}`, () =>
      api.integrationServerAdd(project.id, server.id, replace),
    );
  }

  async function dismiss(id: string) {
    try {
      await api.integrationDismiss(project.id, id);
    } catch (e) {
      logUiError(`Couldn’t dismiss ${id}: ${errorMessage(e)}`);
      notify.error('Couldn’t dismiss the integration', e);
    }
    load();
    window.dispatchEvent(new Event(CHANGED));
  }

  if (!servers || catalog.length === 0 || (offered.length === 0 && waiting.length === 0)) return null;

  return (
    <div className="flex flex-col gap-6">
      {waiting.map((server) => {
        const item = entry(server.id);
        if (!item || server.state.kind !== 'unconnected') return null;
        return (
          <div
            key={server.id}
            className="flex items-center gap-3 rounded-plate bg-panel px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--color-border)]"
          >
            <Logo item={item} logos={logos} />
            <p className="min-w-0 flex-1 text-[13px]">
              <span className="font-medium">.mcp.json runs {item.name}</span>
              <span className="text-muted">
                {' '}
                (“{server.state.name}”), but {item.name} isn’t connected in AVA. Connect it to give this project’s
                agents its key.
              </span>
            </p>
            <Button onClick={() => window.dispatchEvent(new Event(OPEN_PROJECT_INTEGRATIONS))}>Connect</Button>
            <IconButton label="Don’t suggest it again" onClick={() => void dismiss(server.id)}>
              <XIcon className="size-4" />
            </IconButton>
          </div>
        );
      })}

      {offered.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-1">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
              From your integrations
              <span className="num font-normal text-faint">{offered.length}</span>
            </h2>
            <p className="text-muted">
              Servers of the services connected in AVA. Added to .mcp.json with a placeholder for each key, which AVA
              gives the agents it starts.
              {servers.tracked && ' The file is in git: sessions get a change once it is committed.'}
            </p>
          </div>
          <ul className="flex flex-col divide-y divide-border rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]">
            {offered.map((server) => {
              const item = entry(server.id);
              if (!item) return null;
              return (
                <li key={server.id} className="flex min-h-row items-center gap-3 px-3.5 py-2">
                  <Logo item={item} logos={logos} />
                  <span className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-2 font-medium">
                      {item.name}
                      {server.source && <SourceBadge source={server.source} />}
                    </span>
                    {server.state.kind === 'foreign' && (
                      <span className="truncate text-[12.5px] text-muted">
                        Already in this project as “{server.state.name}”
                      </span>
                    )}
                  </span>
                  <span className="ml-auto flex shrink-0 items-center gap-1.5">
                    {server.state.kind === 'added' && (
                      <>
                        <span className="flex items-center gap-1 text-[12.5px] text-success">
                          <CheckIcon className="size-3.5" /> Added
                        </span>
                        <Button
                          variant="ghost"
                          disabled={busy === server.id || !project.path}
                          onClick={() =>
                            void change(server.id, `Couldn’t remove ${item.name}`, () =>
                              api.integrationServerRemove(project.id, server.id),
                            )
                          }
                        >
                          Remove
                        </Button>
                      </>
                    )}
                    {server.state.kind === 'available' && (
                      <Button disabled={busy === server.id || !project.path} onClick={() => void add(server, item)}>
                        <PlugIcon className="size-3.5" /> {busy === server.id ? 'Adding…' : 'Add'}
                      </Button>
                    )}
                    {server.state.kind === 'foreign' && (
                      <Button disabled={busy === server.id || !project.path} onClick={() => void add(server, item)}>
                        Use the integration
                      </Button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
