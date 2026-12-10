import { Gauge } from 'lucide-react';
import { useEffect, useState } from 'react';

import { type Agent, api, type Project, type QuotaWindow } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { formatDuration } from '@/lib/format';
import { localDay } from '@/lib/timeTracking';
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

/** The tightest usage limit of an agent's active account, in percent; null when it reports none. */
function tightestPercent(agent: Agent): number | null {
  const account = agent.accounts.find((a) => a.active) ?? agent.accounts[0];
  const windows = account?.quota?.windows ?? [];
  const tightest = windows.reduce<QuotaWindow | null>((m, w) => (m && m.usedPercent >= w.usedPercent ? m : w), null);
  return tightest ? Math.min(100, Math.max(0, tightest.usedPercent)) : null;
}

/** A limit's colours: calm below 80%, amber from 80%, coral from 90%. */
function heat(percent: number | null): { tone: string; bar: string } {
  if (percent === null || percent < 80) return { tone: '', bar: 'bg-foreground/55' };
  if (percent < 90) return { tone: 'text-warning', bar: 'bg-warning' };
  return { tone: 'text-danger', bar: 'bg-danger' };
}

/** "3 h 44", "51 min": the time spent today, as the sidebar and Home write it. */
function hoursMinutes(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * The sidebar's foot: the numbers that decide whether you can start another agent, in one compact row. The two first
 * agents' tightest limit, then today's time against the daily goal; a click opens the limits panel.
 */
export function QuotaRow({
  agents,
  projects,
  onOpenAgents,
}: {
  agents: Agents;
  projects: Project[];
  onOpenAgents: () => void;
}) {
  const cost = useTodayCost();
  const hidden = useHiddenProviders();
  const goalValue = useSettingValue('stats.dailyGoal');
  const goal = (typeof goalValue === 'number' && goalValue > 0 ? goalValue : 240) * 60;
  const day = localDay();
  const today = projects.reduce((sum, p) => sum + (p.time?.[day] ?? 0), 0);
  const shown = (agents.overview?.agents ?? []).filter((a) => a.path !== null && !hidden.includes(a.kind)).slice(0, 2);
  const cells = [
    ...shown.map((agent) => {
      const percent = tightestPercent(agent);
      const today = agent.kind === 'claude' || agent.kind === 'codex' ? (cost?.[agent.kind] ?? null) : null;
      return {
        key: agent.kind,
        label: agent.kind === 'claude' ? 'Claude' : agent.name,
        value: percent === null ? '–' : `${Math.round(percent)}%`,
        share: percent === null ? 0 : percent / 100,
        ...heat(percent),
        title: [
          `${agent.name}: ${percent === null ? 'no limits reported yet' : `${Math.round(percent)}% of its tightest limit used`}`,
          ...(today !== null ? [`Today: ${money(today)} estimated API cost`] : []),
        ].join('\n'),
      };
    }),
    {
      key: 'today',
      label: 'Today',
      value: hoursMinutes(today),
      share: Math.min(1, today / goal),
      tone: '',
      bar: 'bg-foreground/55',
      title: `${hoursMinutes(today)} in AVA today, of a ${hoursMinutes(goal)} goal`,
    },
  ];
  return (
    <Segment
      label="Usage limits"
      width={360}
      plain
      className="mx-0.5 my-2"
      buttonClass="press grid w-full rounded-[10px] bg-well text-left shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-hover aria-expanded:bg-hover"
      button={
        <span className="grid" style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}>
          {cells.map((cell, i) => (
            <span
              key={cell.key}
              title={cell.title}
              className={`flex min-w-0 flex-col px-2.5 pt-2 pb-2.5 ${i > 0 ? 'shadow-[-1px_0_0_var(--color-border)]' : ''}`}
            >
              <small className="mb-1.5 truncate text-[11px] text-faint">{cell.label}</small>
              <b className={`num text-[13px] leading-4 font-semibold ${cell.tone}`}>{cell.value}</b>
              <span className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-border-strong">
                <span className={`block h-full rounded-full ${cell.bar}`} style={{ width: `${cell.share * 100}%` }} />
              </span>
            </span>
          ))}
        </span>
      }
    >
      {(close) => <QuotaPanel agents={agents} onOpenAgents={onOpenAgents} close={close} today={cost} />}
    </Segment>
  );
}

/** One ring per installed agent, in the title bar while the sidebar is hidden: its tightest limit, today's cost. */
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
  const percent = tightestPercent(agent);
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
