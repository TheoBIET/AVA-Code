import { SignInIcon, TerminalWindowIcon, TrashIcon } from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type FormEvent, useState } from 'react';

import { AGENT_NAMES, type Agent, type AgentAccount, type QuotaWindow, hasAccounts, tracksUsage } from '@/lib/api';
import { timeAgo } from '@/lib/time';
import type { Agents } from '@/lib/useAgents';

import { ProviderIcon } from './ProviderIcon';
import { SkeletonList } from './Skeleton';
import { Button, IconButton, Input } from './ui';

const INSTALL: Record<Agent['kind'], string> = {
  claude: 'https://docs.claude.com/en/docs/claude-code/setup',
  codex: 'https://github.com/openai/codex',
  cursor: 'https://cursor.com/cli',
  antigravity: 'https://antigravity.google/',
  kilo: 'https://kilo.ai/docs/cli',
  opencode: 'https://opencode.ai/docs/',
};

/** The coding agents on this Mac, with their accounts and quotas: a section of the settings. */
export function AgentList({ agents }: { agents: Agents }) {
  const { overview } = agents;
  if (overview === null) return <SkeletonList framed rows={2} label="Looking for installed agents" />;
  return (
    <div className="flex flex-col gap-4">
      {overview.agents.map((agent) => (
        <AgentCard key={agent.kind} agent={agent} agents={agents} tracking={overview.claudeQuotaTracking.enabled} />
      ))}
    </div>
  );
}

function AgentCard({ agent, agents, tracking }: { agent: Agent; agents: Agents; tracking: boolean }) {
  const [adding, setAdding] = useState(false);
  const installed = agent.path !== null;

  return (
    <article className="overflow-hidden rounded-lg border border-border">
      <header className="flex items-center gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="flex items-center gap-2">
            <ProviderIcon kind={agent.kind} className="size-4" />
            <span className="font-medium">{agent.name}</span>
            {agent.version && <span className="text-xs text-muted tabular-nums">{agent.version}</span>}
          </h2>
          <span className="truncate font-mono text-xs text-muted">{agent.path ?? 'Not installed'}</span>
        </div>
        {installed ? (
          !adding && hasAccounts(agent.kind) && <Button onClick={() => setAdding(true)}>Add account</Button>
        ) : (
          <Button onClick={() => void openUrl(INSTALL[agent.kind])}>Install</Button>
        )}
      </header>

      {installed && (
        <div className="divide-y divide-border">
          {agent.accounts.map((account) => (
            <AccountRow key={account.id} account={account} agents={agents} tracking={tracking} />
          ))}
          {adding && <NewAccount agent={agent} agents={agents} onDone={() => setAdding(false)} />}
        </div>
      )}

      {installed && agent.kind === 'claude' && <QuotaTracking agents={agents} enabled={tracking} />}
    </article>
  );
}

function AccountRow({ account, agents, tracking }: { account: AgentAccount; agents: Agents; tracking: boolean }) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const who = [account.email, account.plan, account.organization].filter(Boolean).join(' · ');

  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <button
        type="button"
        role="radio"
        aria-checked={account.active}
        aria-label={`Launch ${account.label} by default`}
        title={account.active ? 'Launches by default' : 'Launch with this account by default'}
        onClick={() => void agents.setActive(account.kind, account.id)}
        className={`grid size-4 shrink-0 place-items-center rounded-full border ${account.active ? 'border-accent' : 'border-border-strong hover:border-muted'}`}
      >
        {account.active && <span className="size-2 rounded-full bg-accent" />}
      </button>

      <div className="flex w-56 min-w-0 shrink-0 flex-col">
        <span className="truncate">{account.label}</span>
        <span className="truncate text-xs text-muted" title={account.home}>
          {account.signedIn ? who || 'Signed in' : 'Not signed in'}
        </span>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {account.quota ? (
          <>
            {account.quota.windows.map((w) => (
              <QuotaMeter key={w.label} window={w} />
            ))}
            <span className="text-[11px] text-muted">
              Reported {timeAgo(new Date(account.quota.updatedAt).toISOString())}
            </span>
          </>
        ) : (
          account.signedIn &&
          tracksUsage(account.kind) && (
            <span className="text-xs text-muted">
              {account.kind === 'claude' && !tracking
                ? 'Quota: turn tracking on below'
                : `Quota shows after ${AGENT_NAMES[account.kind]} runs`}
            </span>
          )
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {account.signedIn ? (
          <IconButton label="Open in Terminal" onClick={() => void agents.open(account.id)}>
            <TerminalWindowIcon className="size-4" />
          </IconButton>
        ) : (
          <Button variant="primary" onClick={() => void agents.signIn(account.id)}>
            Sign in
          </Button>
        )}
        {account.signedIn && (
          <IconButton label="Sign in again" onClick={() => void agents.signIn(account.id)}>
            <SignInIcon className="size-4" />
          </IconButton>
        )}
        {!account.isDefault &&
          (confirmRemove ? (
            <Button
              variant="danger"
              autoFocus
              onBlur={() => setConfirmRemove(false)}
              onClick={() => void agents.remove(account.id)}
            >
              Remove?
            </Button>
          ) : (
            <IconButton label="Remove account" onClick={() => setConfirmRemove(true)}>
              <TrashIcon className="size-4" />
            </IconButton>
          ))}
      </div>
    </div>
  );
}

function QuotaMeter({ window: w }: { window: QuotaWindow }) {
  const high = w.usedPercent >= 90;
  return (
    <div className="grid grid-cols-[64px_1fr_40px] items-center gap-2 text-xs">
      <span className="text-muted">{w.label}</span>
      <div
        role="meter"
        aria-label={`${w.label} limit used`}
        aria-valuenow={Math.round(w.usedPercent)}
        aria-valuemin={0}
        aria-valuemax={100}
        title={w.resetsAt ? `Resets ${timeAgo(new Date(w.resetsAt).toISOString())}` : undefined}
        className="h-1.5 overflow-hidden rounded-full bg-active"
      >
        <div
          className={`h-full rounded-full ${high ? 'bg-danger' : 'bg-muted'}`}
          style={{ width: `${w.usedPercent}%` }}
        />
      </div>
      <span className={`text-right tabular-nums ${high ? 'text-danger' : ''}`}>{Math.round(w.usedPercent)}%</span>
    </div>
  );
}

function NewAccount({ agent, agents, onDone }: { agent: Agent; agents: Agents; onDone: () => void }) {
  const [label, setLabel] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await agents.addAccount(agent.kind, label)) onDone();
  }

  return (
    <form onSubmit={submit} className="flex items-center gap-2 px-4 py-3">
      <Input
        autoFocus
        aria-label="Account name"
        placeholder="Account name, e.g. Client work"
        className="flex-1"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onDone()}
      />
      <Button variant="ghost" onClick={onDone}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" disabled={label.trim() === ''}>
        Add and sign in
      </Button>
    </form>
  );
}

function QuotaTracking({ agents, enabled }: { agents: Agents; enabled: boolean }) {
  return (
    <footer className="flex items-center gap-3 border-t border-border bg-window/40 px-4 py-3 text-muted">
      <p className="flex-1 text-xs">
        {enabled
          ? 'Quota tracking is on: Claude Code reports its usage limits to AVA Code through its status line each time it runs.'
          : 'To show Claude’s usage limits, AVA Code reads them from Claude Code’s status line. A status line you already have keeps working.'}
      </p>
      {enabled ? (
        <Button variant="ghost" onClick={() => void agents.trackClaudeQuota(false)}>
          Turn off
        </Button>
      ) : (
        <Button onClick={() => void agents.trackClaudeQuota(true)}>Track quota</Button>
      )}
    </footer>
  );
}
