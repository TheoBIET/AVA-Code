import { ClockIcon, GaugeIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { type Agent, type AgentKind, api, type Project, type QuotaWindow, logFailure } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { formatDuration } from '@/lib/format';
import { foregroundInterval } from '@/lib/interval';
import { localDay } from '@/lib/timeTracking';
import type { Agents } from '@/lib/useAgents';

import { ProviderIcon } from './ProviderIcon';
import { MARK } from './SidebarSlot';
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
        .catch(logFailure('Couldn’t read today’s usage'));
    };
    load();
    window.addEventListener('focus', load);
    // Focus reads again already: no catch-up call on coming back.
    const stop = foregroundInterval(load, 60_000, { onReturn: false });
    return () => {
      window.removeEventListener('focus', load);
      stop();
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

/** A limit's tone: calm below 80%, amber from 80%, coral from 90%. */
function heat(percent: number | null): 'calm' | 'warm' | 'hot' {
  if (percent === null || percent < 80) return 'calm';
  return percent < 90 ? 'warm' : 'hot';
}

const VALUE_TONE = { calm: 'text-foreground', warm: 'text-warning', hot: 'text-danger' } as const;
const ARC_TONE = { calm: '', warm: 'stroke-warning', hot: 'stroke-danger' } as const;

/** Each provider's arc, in its provider's colour; Cursor's graphite would vanish on dark glass, so it takes muted ink. */
const HUES: Record<AgentKind, string> = {
  claude: 'var(--color-series-claude)',
  codex: 'var(--color-series-codex)',
  cursor: 'var(--color-muted)',
  antigravity: 'var(--color-agent-antigravity)',
  kilo: 'var(--color-agent-kilo)',
};

/** "3 h 44", "51 min": the time spent today, as the sidebar and Home write it. */
function hoursMinutes(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

/** What a ring says: its arc, the figure under it and the tooltip. */
type Cell = {
  key: string;
  kind: AgentKind | null;
  value: string;
  /** From 0 to 1; null draws the track alone. */
  share: number | null;
  tone: 'calm' | 'warm' | 'hot';
  title: string;
};

/** An agent's ring: its active account's tightest limit, each window and today's cost in the tooltip. */
function agentCell(agent: Agent, today: number | null): Cell {
  const account = agent.accounts.find((a) => a.active) ?? agent.accounts[0];
  const windows = account?.quota?.windows ?? [];
  const percent = tightestPercent(agent);
  let unavailable = 'No limits reported yet';
  if (agent.kind === 'kilo') unavailable = 'Balance not available';
  if (agent.kind === 'antigravity') unavailable = 'Usage not available';
  if (agent.kind === 'cursor') unavailable = account?.quotaNote ?? 'Usage not available';
  let value = percent !== null ? `${Math.round(percent)}%` : '–';
  if (agent.kind === 'kilo' && agent.balance != null) value = money(agent.balance);
  const title = [
    agent.kind === 'cursor' && account?.plan ? `${agent.name} · ${account.plan}` : agent.name,
    ...windows.map(
      (w) =>
        `${w.label}: ${Math.round(w.usedPercent)}% used${w.resetsAt !== null ? `, resets in ${until(w.resetsAt)}` : ''}`,
    ),
    ...(agent.kind === 'kilo' && agent.balance != null ? [`Balance: ${money(agent.balance)}`] : []),
    ...(windows.length === 0 && agent.balance == null ? [unavailable] : []),
    ...(today !== null ? [`Today: ${money(today)} estimated API cost`] : []),
  ].join('\n');
  return {
    key: agent.kind,
    kind: agent.kind,
    value,
    share: percent === null ? null : percent / 100,
    tone: heat(percent),
    title,
  };
}

/**
 * The agents' limits at the sidebar's foot: a ring per installed agent in its own colour, its logo inside, filled to
 * its tightest limit (amber from 80%, coral from 90%), then today's time against the daily goal. Folded into the rail,
 * the agents' rings alone, stacked. A click opens the limits panel, where each provider can leave the sidebar.
 */
export function QuotaRings({
  agents,
  projects,
  onOpenAgents,
  folded = false,
}: {
  agents: Agents;
  projects: Project[];
  onOpenAgents: () => void;
  folded?: boolean;
}) {
  const cost = useTodayCost();
  const hidden = useHiddenProviders();
  const goalValue = useSettingValue('stats.dailyGoal');
  const goal = (typeof goalValue === 'number' && goalValue > 0 ? goalValue : 240) * 60;
  const day = localDay();
  const spent = projects.reduce((sum, p) => sum + (p.time?.[day] ?? 0), 0);
  const shown = (agents.overview?.agents ?? []).filter((a) => a.path !== null && !hidden.includes(a.kind));
  const cells: Cell[] = shown.map((agent) =>
    agentCell(agent, agent.kind === 'claude' || agent.kind === 'codex' ? (cost?.[agent.kind] ?? null) : null),
  );
  if (!folded) {
    cells.push({
      key: 'today',
      kind: null,
      value: hoursMinutes(spent),
      share: Math.min(1, spent / goal),
      tone: 'calm',
      title: `${hoursMinutes(spent)} in AVA today, of a ${hoursMinutes(goal)} goal`,
    });
  }
  const panel = (close: () => void) => (
    <QuotaPanel agents={agents} onOpenAgents={onOpenAgents} close={close} today={cost} />
  );

  if (folded) {
    return (
      <Segment
        label="Usage limits"
        width={360}
        plain
        className="shrink-0"
        buttonClass="press flex w-target-md flex-col items-center gap-1.5 rounded-[12px] py-1.5 hover:bg-hover aria-expanded:bg-hover"
        button={
          cells.length > 0 ? (
            cells.map((cell) => (
              <span key={cell.key} title={cell.title} className="grid">
                <Ring cell={cell} size={MARK.md} />
              </span>
            ))
          ) : (
            <GaugeIcon className="size-4 text-muted" />
          )
        }
      >
        {panel}
      </Segment>
    );
  }
  return (
    <Segment
      label="Usage limits"
      width={360}
      plain
      className="mx-0.5 my-2 shrink-0"
      buttonClass="press grid w-full rounded-plate bg-well px-1 pt-2.5 pb-2 shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-hover aria-expanded:bg-hover"
      button={
        <span className="grid" style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}>
          {cells.map((cell) => (
            <span key={cell.key} title={cell.title} className="flex min-w-0 flex-col items-center gap-1.5">
              <Ring cell={cell} size={MARK.sm} />
              <b className={`num truncate text-[11px] leading-[14px] font-semibold ${VALUE_TONE[cell.tone]}`}>
                {cell.value}
              </b>
            </span>
          ))}
        </span>
      }
    >
      {panel}
    </Segment>
  );
}

const STROKE = 2.5;

/**
 * A ring filled to its share in the provider's colour, over a track of the same hue, the provider's mark inside;
 * today's time is an iris ring around a clock.
 */
function Ring({ cell, size }: { cell: Cell; size: number }) {
  const radius = (size - STROKE) / 2;
  const circumference = 2 * Math.PI * radius;
  const hue = cell.kind ? HUES[cell.kind] : 'var(--color-accent)';
  const track: Record<string, string> = { stroke: `color-mix(in oklab, ${hue} 22%, transparent)` };
  return (
    <span className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={STROKE} style={track} />
        {cell.share !== null && cell.share > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - cell.share)}
            className={`transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none ${ARC_TONE[cell.tone]}`}
            style={cell.tone === 'calm' ? { stroke: hue } : undefined}
          />
        )}
      </svg>
      {cell.kind ? (
        <ProviderIcon kind={cell.kind} className={size < 28 ? 'size-[11px]' : 'size-[13px]'} />
      ) : (
        <ClockIcon className={`text-accent-text ${size < 28 ? 'size-[11px]' : 'size-[13px]'}`} />
      )}
    </span>
  );
}
