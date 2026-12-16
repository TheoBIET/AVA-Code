import { ArrowClockwiseIcon } from '@getnothing/icons';
import { useState } from 'react';

import { type Agent, type AgentAccount } from '@/lib/api';
import { setSetting, useUserSettingValue } from '@/lib/appearance';
import { formatDuration } from '@/lib/format';
import { heat, shortestFirst, tightest as tightestOf } from '@/lib/quotaWindows';
import { timeAgo } from '@/lib/time';
import type { Agents } from '@/lib/useAgents';

import { ProviderIcon } from '../ProviderIcon';
import { Button } from '../ui';
import { PanelHeader, Segment } from './Segment';

/** The providers the user took out of the sidebar's rings (`settings.json`); the panel still lists them. */
const HIDDEN_PROVIDERS_KEY = 'usage.hiddenProviders';

export function useHiddenProviders(): string[] {
  const value = useUserSettingValue(HIDDEN_PROVIDERS_KEY);
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** A small switch: whether the provider has its ring in the sidebar. */
function TitleBarSwitch({ name, on, onChange }: { name: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`Show ${name} in the sidebar`}
      title={on ? 'Shown in the sidebar' : 'Hidden from the sidebar'}
      onClick={() => onChange(!on)}
      className={`relative h-3.5 w-6 shrink-0 rounded-full transition-colors duration-150 ${on ? 'bg-accent' : 'bg-border-strong'}`}
    >
      <span
        className={`absolute top-0.5 left-0.5 size-2.5 rounded-full bg-white shadow-sm transition-transform duration-150 ${
          on ? 'translate-x-2.5' : ''
        }`}
      />
    </button>
  );
}

/**
 * One status bar item for every installed agent: each one's logo and its active account's tightest usage limit;
 * the panel lists every account of every agent.
 */
export function QuotaSegments({ agents, onOpenAgents }: { agents: Agents; onOpenAgents: () => void }) {
  const installed = agents.overview?.agents.filter((a) => a.path !== null) ?? [];
  if (installed.length === 0) return null;

  return (
    <Segment
      label="Usage limits"
      width={360}
      button={
        <span className="flex items-center gap-3">
          {installed.map((agent) => (
            <Tightest key={agent.kind} agent={agent} />
          ))}
        </span>
      }
    >
      {(close) => <QuotaPanel agents={agents} onOpenAgents={onOpenAgents} close={close} />}
    </Segment>
  );
}

/** The panel's body: every account of every agent with its limits, a refresh, and a way to manage accounts. */
export function QuotaPanel({
  agents,
  onOpenAgents,
  close,
  today,
}: {
  agents: Agents;
  onOpenAgents: () => void;
  close: () => void;
  /** Today's estimated API cost per provider, shown in each agent's header. */
  today?: { claude: number; codex: number } | null;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const hidden = useHiddenProviders();
  const installed = agents.overview?.agents.filter((a) => a.path !== null) ?? [];

  async function refresh() {
    setRefreshing(true);
    await agents.reload();
    setRefreshing(false);
  }

  return (
    <>
      <PanelHeader title="Usage limits">
        <button
          type="button"
          title="Refresh"
          aria-label="Refresh usage limits"
          onClick={() => void refresh()}
          className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
        >
          <ArrowClockwiseIcon className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </PanelHeader>
      <div className="flex flex-col overflow-y-auto">
        {installed.map((agent) => (
          <section key={agent.kind} className="flex flex-col border-b border-border last:border-b-0">
            <h3 className="flex items-center gap-2 px-3 pt-3 text-xs text-muted">
              <ProviderIcon kind={agent.kind} className="size-3.5" />
              <span className="font-medium text-foreground">{agent.name}</span>
              {agent.kind === 'cursor' && agent.accounts[0]?.plan && <span>· {agent.accounts[0].plan}</span>}
              {agent.version && <span className="truncate tabular-nums">{agent.version}</span>}
              <span className="ml-auto flex shrink-0 items-center gap-3">
                {today && (agent.kind === 'claude' || agent.kind === 'codex') && (
                  <span className="tabular-nums">${today[agent.kind].toFixed(2)} today</span>
                )}
                <TitleBarSwitch
                  name={agent.name}
                  on={!hidden.includes(agent.kind)}
                  onChange={(on) =>
                    void setSetting(
                      HIDDEN_PROVIDERS_KEY,
                      on ? hidden.filter((kind) => kind !== agent.kind) : [...hidden, agent.kind],
                    )
                  }
                />
              </span>
            </h3>
            <div className="flex flex-col divide-y divide-border">
              {agent.accounts.map((a) => (
                <AccountQuota key={a.id} account={a} balance={agent.balance} />
              ))}
            </div>
          </section>
        ))}
      </div>
      <footer className="flex justify-end border-t border-border px-2 py-2">
        <Button
          variant="ghost"
          onClick={() => {
            close();
            onOpenAgents();
          }}
        >
          Manage accounts
        </Button>
      </footer>
    </>
  );
}

function Tightest({ agent }: { agent: Agent }) {
  const account = agent.accounts.find((a) => a.active) ?? agent.accounts[0];
  const windows = account?.quota?.windows ?? [];
  const tightest = tightestOf(windows);
  return (
    <span className="flex items-center gap-1.5">
      <ProviderIcon kind={agent.kind} />
      {agent.kind === 'kilo' && agent.balance != null && (
        <span className="tabular-nums">${agent.balance.toFixed(2)}</span>
      )}
      {tightest ? (
        <>
          <Meter percent={tightest.usedPercent} className="w-8" />
          <span className={`tabular-nums ${HEAT_TEXT[heat(tightest.usedPercent)]}`}>
            {Math.round(tightest.usedPercent)}%
          </span>
          {tightest.resetsAt !== null && <span className="text-faint tabular-nums">{until(tightest.resetsAt)}</span>}
        </>
      ) : (
        agent.balance == null && <span className="text-faint">–</span>
      )}
    </span>
  );
}

function AccountQuota({ account, balance }: { account: AgentAccount; balance?: number | null }) {
  let unavailable = account.signedIn ? 'No limits reported yet: they show after the next run.' : 'Not signed in.';
  if (account.kind === 'kilo') unavailable = 'Balance not available.';
  if (account.kind === 'antigravity' || account.kind === 'opencode') unavailable = 'Usage not available.';
  if (account.kind === 'cursor') unavailable = account.quotaNote ?? 'Usage not available.';
  return (
    <section className="flex flex-col gap-2 px-3 py-3">
      <div className="flex items-baseline gap-2">
        <span className="font-medium">{account.label}</span>
        {account.active && <span className="text-xs text-muted">In use</span>}
        <span className="ml-auto truncate text-xs text-muted">{account.email ?? account.plan}</span>
      </div>
      {account.kind === 'kilo' && balance != null && (
        <span className="text-xs text-muted">Credit balance: ${balance.toFixed(2)}</span>
      )}
      {account.quota ? (
        <>
          {shortestFirst(account.quota.windows).map((w) => (
            <div key={w.label} className="grid grid-cols-[96px_1fr_36px] items-center gap-2 text-xs">
              <span className="text-muted">{w.label}</span>
              <div className="flex flex-col gap-1">
                <Meter percent={w.usedPercent} />
                {w.resetsAt !== null && <span className="text-[11px] text-faint">Resets in {until(w.resetsAt)}</span>}
              </div>
              <span className={`self-start text-right tabular-nums ${HEAT_TEXT[heat(w.usedPercent)]}`}>
                {Math.round(w.usedPercent)}%
              </span>
            </div>
          ))}
          <span className="text-[11px] text-faint">
            Reported {timeAgo(new Date(account.quota.updatedAt).toISOString())}
          </span>
        </>
      ) : (
        balance == null && <span className="text-xs text-muted">{unavailable}</span>
      )}
    </section>
  );
}

function Meter({ percent, className = '' }: { percent: number; className?: string }) {
  return (
    <span className={`block h-1 overflow-hidden rounded-full bg-active ${className}`}>
      <span
        className={`block h-full rounded-full ${HEAT_BAR[heat(percent)]}`}
        style={{ width: `${Math.min(100, percent)}%` }}
      />
    </span>
  );
}

/** A window's heat, as in the sidebar's rings: amber from 80%, coral from 90%. */
const HEAT_TEXT = { calm: '', warm: 'text-warning', hot: 'text-danger' } as const;
const HEAT_BAR = { calm: 'bg-muted', warm: 'bg-warning', hot: 'bg-danger' } as const;

const until = (at: number) => formatDuration((at - Date.now()) / 1000);
