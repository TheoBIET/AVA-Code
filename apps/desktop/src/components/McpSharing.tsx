import { StackIcon, WarningIcon } from '@getnothing/icons';
import { useCallback, useEffect, useState } from 'react';

import { api, type McpSharing as Sharing, type Project } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { optimistic } from '@/lib/optimistic';

import { Card, Row, Toggle } from './SettingsParts';

/** How many processes the stdio servers make with `sessions` agents at work, and with sharing as chosen. */
export function mcpLoad(sharing: Sharing | null): {
  stdio: number;
  unshared: number;
  sessions: number;
  processes: number;
} {
  const stdio = sharing?.servers.length ?? 0;
  const unshared = sharing?.servers.filter((s) => !s.shared).length ?? 0;
  const sessions = sharing?.sessions ?? 0;
  return { stdio, unshared, sessions, processes: unshared * sessions + (stdio - unshared) };
}

/** The project's MCP sharing, read once and kept for the next paint. */
export function useMcpSharing(projectId: string): [Sharing | null, () => void] {
  const key = `mcp-sharing:${projectId}`;
  const [sharing, setSharing] = useState<Sharing | null>(() => peek(key));
  const load = useCallback(() => {
    api.mcpSharing(projectId).then(
      (s) => setSharing(keep(key, s)),
      () => {},
    );
  }, [projectId, key]);
  useEffect(load, [load]);
  return [sharing, load];
}

/**
 * MCP diet, in the project's MCP view: each agent starts its own copy of every stdio server of `.mcp.json`, so N
 * sessions run N of each. A server shared between sessions runs once, from AVA, and the agents AVA launches get its
 * address instead. Servers that keep state per client stay unshared unless the user says otherwise.
 */
export function McpSharingBlock({ project }: { project: Project }) {
  const [sharing, load] = useMcpSharing(project.id);
  const [local, setLocal] = useState<Sharing | null>(null);
  const shown = local ?? sharing;
  if (!shown || shown.servers.length === 0) return null;
  const { unshared, sessions, processes } = mcpLoad(shown);

  function set(name: string, shared: boolean) {
    const before = shown;
    void optimistic({
      apply: () =>
        setLocal(before && { ...before, servers: before.servers.map((s) => (s.name === name ? { ...s, shared } : s)) }),
      call: () => api.setMcpShared(project.id, name, shared),
      commit: () => {
        setLocal(null);
        load();
      },
      rollback: () => setLocal(null),
      error: shared ? `Couldn’t share ${name}` : `Couldn’t stop sharing ${name}`,
    });
  }

  return (
    <section className="flex flex-col gap-2.5">
      <header className="flex flex-col gap-1">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">Across sessions</h2>
        <p className="max-w-[64ch] text-xs leading-[17px] text-muted">
          Every agent starts its own copy of each stdio server. Shared, a server runs once from AVA and the agents it
          launches in this project connect to it; the project’s files and your settings stay as they are.
        </p>
      </header>
      {unshared > 0 && sessions > 1 && (
        <p className="flex items-start gap-2 rounded-plate bg-warning/10 px-3 py-2 text-xs leading-[17px] text-foreground shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-warning)_30%,transparent)]">
          <WarningIcon className="mt-px size-3.5 shrink-0 text-warning" />
          <span>
            With an agent in each of its {sessions} sessions, this project runs{' '}
            <span className="num font-medium">{processes}</span> MCP server processes: {unshared}{' '}
            {unshared === 1 ? 'server' : 'servers'} × {sessions}. Share the ones that keep no state per agent.
          </span>
        </p>
      )}
      <Card>
        {shown.servers.map((server) => {
          let detail = server.stateful
            ? 'Keeps state per agent (a browser, a shell): sharing would mix sessions. Best left unshared.'
            : `${sessions} ${sessions === 1 ? 'copy' : 'copies'} with an agent in each session.`;
          if (server.shared && server.running) {
            detail = `One process for every session · ${server.clients} ${server.clients === 1 ? 'agent' : 'agents'} connected${server.pid ? ` · pid ${server.pid}` : ''}`;
          } else if (server.shared) {
            detail = 'Starts once, with the next agent launched in this project.';
          }
          return (
            <Row
              key={server.name}
              label={server.name}
              detail={
                <span className="flex items-center gap-1.5">
                  {server.shared && server.running && <StackIcon className="size-3 shrink-0 text-success" />}
                  <span className={server.stateful && !server.shared ? 'text-warning' : ''}>{detail}</span>
                </span>
              }
            >
              <span className="text-xs text-muted">Share between sessions</span>
              <Toggle
                label={`Share ${server.name} between sessions`}
                on={server.shared}
                onChange={(on) => set(server.name, on)}
              />
            </Row>
          );
        })}
      </Card>
    </section>
  );
}
