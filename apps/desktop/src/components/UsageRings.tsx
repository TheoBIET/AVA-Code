import { ClockIcon, GaugeIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { type Agent, type AgentKind, api, type Project, logFailure } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { formatDuration } from '@/lib/format';
import { foregroundInterval } from '@/lib/interval';
import { heat, ringGeometry, shortestFirst, tightest } from '@/lib/quotaWindows';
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

const clampPercent = (percent: number) => Math.min(100, Math.max(0, percent));

const VALUE_TONE = { calm: 'text-foreground', warm: 'text-warning', hot: 'text-danger' } as const;
const ARC_TONE = { calm: '', warm: 'stroke-warning', hot: 'stroke-danger' } as const;

/** Each provider's arc, in its provider's colour; Cursor's graphite would vanish on dark glass, so it takes muted ink. */
const HUES: Record<AgentKind, string> = {
  claude: 'var(--color-series-claude)',
  codex: 'var(--color-series-codex)',
  cursor: 'var(--color-muted)',
  antigravity: 'var(--color-agent-antigravity)',
  kilo: 'var(--color-agent-kilo)',
  opencode: 'var(--color-agent-opencode)',
};

/** "3 h 44", "51 min": the time spent today, as the sidebar and Home write it. */
function hoursMinutes(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

type Tone = 'calm' | 'warm' | 'hot';

/** One arc of a ring: a limit window's share used, from 0 to 1, and its heat. */
type Arc = { share: number; tone: Tone };

/** What a ring says: its arcs, the figure under it and the tooltip. */
type Cell = {
  key: string;
  kind: AgentKind | null;
  value: string;
  /** One per limit window, from the outside in; none draws the track alone. */
  arcs: Arc[];
  tone: Tone;
  title: string;
};

/** Where a window's ring sits, said in the tooltip when there are several. */
function placeOf(index: number, count: number): string {
  if (count < 2) return '';
  if (index === 0) return ' (outer ring)';
  if (index === count - 1) return ' (inner ring)';
  return count === 3 ? ' (middle ring)' : ` (ring ${index + 1} from the outside)`;
}

/**
 * An agent's ring: a concentric arc per limit window of its active account, the shortest outside, each in its own
 * heat; the tightest one's figure under it; every window with its reset, and today's cost, in the tooltip.
 */
function agentCell(agent: Agent, today: number | null): Cell {
  const account = agent.accounts.find((a) => a.active) ?? agent.accounts[0];
  const windows = shortestFirst(account?.quota?.windows ?? []);
  const worst = tightest(windows);
  const percent = worst ? clampPercent(worst.usedPercent) : null;
  let unavailable = 'No limits reported yet';
  if (agent.kind === 'kilo') unavailable = 'Balance not available';
  if (agent.kind === 'antigravity' || agent.kind === 'opencode') unavailable = 'Usage not available';
  if (agent.kind === 'cursor') unavailable = account?.quotaNote ?? 'Usage not available';
  let value = percent !== null ? `${Math.round(percent)}%` : '–';
  if (agent.kind === 'kilo' && agent.balance != null) value = money(agent.balance);
  const title = [
    agent.kind === 'cursor' && account?.plan ? `${agent.name} · ${account.plan}` : agent.name,
    ...windows.map(
      (w, i) =>
        `${w.label}${placeOf(i, windows.length)}: ${Math.round(w.usedPercent)}% used${w.resetsAt !== null ? `, resets in ${until(w.resetsAt)}` : ''}`,
    ),
    ...(agent.kind === 'kilo' && agent.balance != null ? [`Balance: ${money(agent.balance)}`] : []),
    ...(windows.length === 0 && agent.balance == null ? [unavailable] : []),
    ...(today !== null ? [`Today: ${money(today)} estimated API cost`] : []),
  ].join('\n');
  return {
    key: agent.kind,
    kind: agent.kind,
    value,
    arcs: windows.map((w) => ({ share: clampPercent(w.usedPercent) / 100, tone: heat(w.usedPercent) })),
    tone: heat(percent),
    title,
  };
}

/**
 * The agents' limits at the sidebar's foot: a ring per installed agent in its own colour, with a concentric arc per
 * limit window (the shortest outside, each amber from 80%, coral from 90%), its logo inside up to two windows and the
 * tightest window's figure from three; then today's time against the daily goal. Folded into the rail,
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
      arcs: [{ share: Math.min(1, spent / goal), tone: 'calm' }],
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

/**
 * Concentric arcs, one per limit window, each filled to its share in the provider's colour (or its heat) over a track
 * of the same hue; inside, the provider's mark, or from three windows the tightest one's figure. Today's time is an
 * iris ring around a clock.
 */
function Ring({ cell, size }: { cell: Cell; size: number }) {
  const { stroke, radii, logo } = ringGeometry(cell.arcs.length, size);
  const hue = cell.kind ? HUES[cell.kind] : 'var(--color-accent)';
  const track: Record<string, string> = { stroke: `color-mix(in oklab, ${hue} 22%, transparent)` };
  const icon = size < 28 ? 'size-[11px]' : 'size-[13px]';
  let middle = <ClockIcon className={`text-accent-text ${icon}`} />;
  if (cell.kind) {
    const figure = Math.round(Math.max(...cell.arcs.map((arc) => arc.share)) * 100);
    middle = logo ? (
      <ProviderIcon kind={cell.kind} className={icon} />
    ) : (
      <span
        className={`num leading-none font-semibold tracking-tight ${figure >= 100 ? 'text-[7px]' : 'text-[8px]'} ${VALUE_TONE[cell.tone]}`}
      >
        {figure}
      </span>
    );
  }
  return (
    <span className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden="true">
        {radii.map((radius, i) => {
          const arc = cell.arcs[i];
          const circumference = 2 * Math.PI * radius;
          return (
            <g key={i}>
              <circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke} style={track} />
              {arc && arc.share > 0 && (
                <circle
                  cx={size / 2}
                  cy={size / 2}
                  r={radius}
                  fill="none"
                  strokeWidth={stroke}
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={circumference * (1 - arc.share)}
                  className={`transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none ${ARC_TONE[arc.tone]}`}
                  style={arc.tone === 'calm' ? { stroke: hue } : undefined}
                />
              )}
            </g>
          );
        })}
      </svg>
      {middle}
    </span>
  );
}
