import { Gauge } from 'lucide-react';
import { useEffect, useState } from 'react';

import { type Agent, api, type QuotaWindow } from '@/lib/api';
import { formatDuration } from '@/lib/format';
import type { Agents } from '@/lib/useAgents';

import { ProviderIcon, providerColor } from './ProviderIcon';
import { QuotaPanel, useHiddenProviders } from './statusbar/QuotaSegment';
import { Segment } from './statusbar/Segment';

const money = (n: number) => `$${n.toFixed(2)}`;
const until = (at: number) => formatDuration((at - Date.now()) / 1000);

/** Today's estimated API cost per provider (midnight to midnight, local), from the agents' logs; read once a minute. */
function useTodayCost() {
  const [cost, setCost] = useState<{ claude: number; codex: number } | null>(null);
  useEffect(() => {
    const load = () => {
      api
        .usageReport(1)
        .then((r) => setCost(r.days.at(-1) ?? { claude: 0, codex: 0 }))
        .catch(() => {});
    };
    load();
    window.addEventListener('focus', load);
    const id = setInterval(load, 60_000);
    return () => {
      window.removeEventListener('focus', load);
      clearInterval(id);
    };
  }, []);
  return cost;
}

/** One ring per installed agent in the title bar: its tightest usage limit, and today's estimated API cost. */
export function UsageRings({ agents, onOpenAgents }: { agents: Agents; onOpenAgents: () => void }) {
  const cost = useTodayCost();
  const hidden = useHiddenProviders();
  const installed = agents.overview?.agents.filter((a) => a.path !== null) ?? [];
  if (installed.length === 0) return null;
  const shown = installed.filter((agent) => !hidden.includes(agent.kind));
  return (
    <div className="text-xs">
      <Segment
        label="Usage limits"
        width={360}
        align="right"
        below
        buttonClass="h-7 gap-3 rounded-md"
        button={
          shown.length > 0 ? (
            shown.map((agent) => (
              <Counter
                key={agent.kind}
                agent={agent}
                today={agent.kind === 'claude' || agent.kind === 'codex' ? (cost?.[agent.kind] ?? null) : null}
              />
            ))
          ) : (
            // Every ring hidden: the panel still opens from here.
            <Gauge className="size-3.5 text-muted" />
          )
        }
      >
        {(close) => <QuotaPanel agents={agents} onOpenAgents={onOpenAgents} close={close} today={cost} />}
      </Segment>
    </div>
  );
}

function Counter({ agent, today }: { agent: Agent; today: number | null }) {
  const account = agent.accounts.find((a) => a.active) ?? agent.accounts[0];
  const windows = account?.quota?.windows ?? [];
  const tightest = windows.reduce<QuotaWindow | null>((m, w) => (m && m.usedPercent >= w.usedPercent ? m : w), null);
  const percent = tightest ? Math.min(100, Math.max(0, tightest.usedPercent)) : null;
  let unavailable = 'No limits reported yet';
  if (agent.kind === 'kilo') unavailable = 'Balance not available';
  if (agent.kind === 'antigravity') unavailable = 'Usage not available';
  if (agent.kind === 'cursor') unavailable = account?.quotaNote ?? 'Usage not available';
  let value = percent !== null ? `${Math.round(percent)}%` : '–';
  if (agent.kind === 'kilo' && agent.balance != null) value = money(agent.balance);
  const tip = [
    agent.kind === 'cursor' && account?.plan ? `${agent.name} · ${account.plan}` : agent.name,
    ...windows.map(
      (w) =>
        `${w.label}: ${Math.round(w.usedPercent)}% used${w.resetsAt !== null ? `, resets in ${until(w.resetsAt)}` : ''}`,
    ),
    ...(agent.kind === 'kilo' && agent.balance != null ? [`Balance: ${money(agent.balance)}`] : []),
    ...(windows.length === 0 && agent.balance == null ? [unavailable] : []),
    ...(today !== null ? [`Today: ${money(today)} estimated API cost`] : []),
  ].join('\n');
  return (
    <span title={tip} className="flex items-center gap-1.5">
      <Ring percent={percent} kind={agent.kind} />
      <span className={`tabular-nums ${percent !== null && percent >= 90 ? 'text-danger' : 'text-foreground'}`}>
        {value}
      </span>
      {today !== null && <span className="text-muted tabular-nums">{money(today)}</span>}
    </span>
  );
}

const SIZE = 18;
const STROKE = 2;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** A ring filled to the limit's percent, the provider's mark inside. Over 90% the arc turns to the danger colour. */
function Ring({ percent, kind }: { percent: number | null; kind: Agent['kind'] }) {
  const hot = percent !== null && percent >= 90;
  return (
    <span className="relative grid shrink-0 place-items-center" style={{ width: SIZE, height: SIZE }}>
      <svg width={SIZE} height={SIZE} className="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill="none" strokeWidth={STROKE} className="stroke-active" />
        {percent !== null && (
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - percent / 100)}
            className={`transition-[stroke-dashoffset] duration-500 ${hot ? 'stroke-danger' : ''}`}
            style={hot ? undefined : { stroke: providerColor(kind) }}
          />
        )}
      </svg>
      <ProviderIcon kind={kind} className="size-2.5" />
    </span>
  );
}
