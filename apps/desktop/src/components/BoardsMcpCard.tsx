import { ArrowsClockwiseIcon, CheckIcon, CopyIcon, KanbanIcon, PlusIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { AGENT_NAMES, api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { optimistic } from '@/lib/optimistic';
import { MACHINE } from '@/lib/platform';

type Agent = 'claude' | 'codex';
const AGENTS: Agent[] = ['claude', 'codex'];
/** What an agent can do with the boards: the server's tools. */
const TOOLS = ['list_projects', 'list_tasks', 'create_task', 'update_task', 'archive_task', 'delete_task'];

type State = 'checking' | 'added' | 'missing' | 'outdated' | 'busy';

function tone(state: State): string {
  if (state === 'added') return 'text-success';
  return 'text-muted';
}

/**
 * AVA's own MCP server, the task boards, presented first: whether Claude Code and Codex have it, read from their CLIs
 * each time (`mcp get`), so the status survives a restart; one click adds it.
 */
export function BoardsMcpCard() {
  const [url, setUrl] = useState<string | null>(null);
  const [header, setHeader] = useState<string | null>(null);
  const [states, setStates] = useState<Record<Agent, State>>(() => ({
    claude: peek<string>('boards-mcp:claude') === 'added' ? 'added' : 'checking',
    codex: peek<string>('boards-mcp:codex') === 'added' ? 'added' : 'checking',
  }));
  const [copied, setCopied] = useState<'url' | 'header' | null>(null);
  const set = (agent: Agent, state: State) => setStates((s) => ({ ...s, [agent]: state }));

  useEffect(() => {
    void api.boardMcpUrl().then(setUrl, () => {});
    void api.boardMcpHeader().then(setHeader, () => {});
    for (const agent of AGENTS) {
      void api.boardMcpStatus(agent).then(
        (state) => set(agent, keep(`boards-mcp:${agent}`, state)),
        () => set(agent, 'missing'),
      );
    }
  }, []);

  function copy(what: 'url' | 'header', text: string | null) {
    if (!text) return;
    void navigator.clipboard.writeText(text);
    setCopied(what);
    window.setTimeout(() => setCopied(null), 1400);
  }

  async function add(agent: Agent) {
    const before = states[agent];
    set(agent, 'busy');
    await optimistic({
      call: () => api.boardMcpInstall(agent),
      commit: () => set(agent, keep(`boards-mcp:${agent}`, 'added')),
      rollback: () => set(agent, before),
      error: `Couldn’t add the boards to ${AGENT_NAMES[agent]}`,
    });
  }

  return (
    <section className="relative overflow-hidden rounded-xl border border-border bg-gradient-to-b from-accent/[0.07] to-transparent">
      <div className="flex flex-col gap-5 p-6">
        <div className="flex items-start gap-4">
          <span className="grid size-12 shrink-0 place-items-center rounded-[14px] bg-accent text-white shadow-[0_4px_14px_-4px] shadow-accent/60">
            <KanbanIcon className="size-6" variant="regular" />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-xs font-medium text-accent-text">Built into AVA</p>
            <h3 className="text-[17px] font-semibold tracking-[-0.015em]">Task boards</h3>
            <p className="max-w-[62ch] text-muted">
              Agents list the projects, read a board, create tasks and move them as they work. The board follows live.
              Only this {MACHINE} reaches it, while AVA runs.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {TOOLS.map((tool) => (
            <code
              key={tool}
              className="rounded-md border border-border bg-panel/70 px-2 py-0.5 font-mono text-[11.5px] text-muted"
            >
              {tool}
            </code>
          ))}
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {AGENTS.map((agent) => {
            const state = states[agent];
            const added = state === 'added';
            return (
              <div
                key={agent}
                className="flex min-h-14 items-center gap-3 rounded-lg border border-border bg-panel px-3.5 py-2.5"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{AGENT_NAMES[agent]}</span>
                  <span className={`flex items-center gap-1.5 text-xs ${tone(state)}`}>
                    {added && <span className="size-1.5 rounded-full bg-success" />}
                    {added && 'Connected'}
                    {state === 'missing' && 'Not added yet'}
                    {state === 'outdated' && 'An update is ready'}
                    {state === 'checking' && 'Checking…'}
                    {state === 'busy' && 'Adding…'}
                  </span>
                </span>
                {added ? (
                  <CheckIcon className="size-4 shrink-0 text-success" aria-hidden />
                ) : (
                  <button
                    type="button"
                    disabled={state === 'busy' || state === 'checking'}
                    onClick={() => void add(agent)}
                    className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[13px] font-medium text-white transition-opacity duration-100 hover:opacity-90 disabled:opacity-50"
                  >
                    {state === 'outdated' ? (
                      <ArrowsClockwiseIcon className="size-3.5" />
                    ) : (
                      <PlusIcon className="size-3.5" />
                    )}
                    {state === 'outdated' ? 'Update' : 'Add'}
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>Other agents:</span>
          <code className="rounded bg-hover px-1.5 py-0.5 font-mono select-all">{url ?? '…'}</code>
          <button
            type="button"
            aria-label="Copy the address"
            onClick={() => copy('url', url)}
            className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
          >
            {copied === 'url' ? <CheckIcon className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}
          </button>
          <span>with the header</span>
          {/* The token stays off the screen: copied, not shown. */}
          <code className="rounded bg-hover px-1.5 py-0.5 font-mono">X-Ava-Token: ••••••••</code>
          <button
            type="button"
            aria-label="Copy the header"
            onClick={() => copy('header', header)}
            className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
          >
            {copied === 'header' ? <CheckIcon className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}
          </button>
        </div>
      </div>
    </section>
  );
}
