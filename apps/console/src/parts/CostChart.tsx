import { AGENT_NAMES, ProviderIcon } from '@ava/ui';
import { useId } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import type { UsageRow } from '../api';
import { formatCost, formatCostShort, formatLongDay, formatShortDay } from '../format';

/** One day of the chart: the cost of each agent. */
export type CostDay = { day: string; claude: number; codex: number; other: number };

const SERIES = [
  { key: 'claude', label: AGENT_NAMES.claude, fill: 'var(--color-series-claude)', swatch: 'bg-series-claude' },
  { key: 'codex', label: AGENT_NAMES.codex, fill: 'var(--color-series-codex)', swatch: 'bg-series-codex' },
  { key: 'other', label: 'Other agents', fill: 'var(--color-faint)', swatch: 'bg-faint' },
] as const;

/** The days of a range, each agent's cost added up, days without usage at zero. */
export function costDays(days: string[], rows: UsageRow[]): CostDay[] {
  const byDay = new Map<string, CostDay>(days.map((day) => [day, { day, claude: 0, codex: 0, other: 0 }]));
  for (const row of rows) {
    const entry = byDay.get(row.day);
    if (!entry) continue;
    if (row.agent === 'claude') entry.claude += row.cost;
    else if (row.agent === 'codex') entry.codex += row.cost;
    else entry.other += row.cost;
  }
  return [...byDay.values()];
}

function isDay(value: unknown): value is CostDay {
  return typeof value === 'object' && value !== null && 'day' in value && 'claude' in value;
}

function DayTooltip({ active, payload }: { active?: boolean; payload?: readonly { payload?: unknown }[] }) {
  const row: unknown = payload?.[0]?.payload;
  if (!active || !isDay(row)) return null;
  const total = row.claude + row.codex + row.other;
  return (
    <div className="glass relative flex min-w-48 flex-col gap-1.5 rounded-control px-3 py-2.5 text-xs glass-strong">
      <span className="font-medium">{formatLongDay(row.day)}</span>
      {SERIES.filter((s) => s.key !== 'other' || row.other >= 0.005).map((s) => (
        <span key={s.key} className="flex items-center gap-1.5 text-muted">
          <span className={`size-2 rounded-[2px] ${s.swatch}`} />
          {s.label}
          <span className="num ml-auto pl-4 text-foreground">{formatCost(row[s.key])}</span>
        </span>
      ))}
      <span className="mt-0.5 flex border-t border-border pt-1.5 text-muted">
        Total
        <span className="num ml-auto font-medium text-foreground">{formatCost(total)}</span>
      </span>
    </div>
  );
}

const axis = { fontSize: 11, fill: 'var(--color-faint)' };

/**
 * Estimated cost per day, Claude Code and Codex stacked in their providers' colours, with the period's average as a
 * dashed line. Hover a day for its figures; a table under it reads the same to screen readers.
 */
export function CostChart({ days, height = 220 }: { days: CostDay[]; height?: number }) {
  const total = days.reduce((sum, d) => sum + d.claude + d.codex + d.other, 0);
  const average = days.length > 0 ? total / days.length : 0;
  const hasOther = days.some((d) => d.other >= 0.005);
  const thin = days.length > 45;
  const totals = {
    claude: days.reduce((s, d) => s + d.claude, 0),
    codex: days.reduce((s, d) => s + d.codex, 0),
    other: days.reduce((s, d) => s + d.other, 0),
  };

  return (
    <figure className="flex flex-col gap-3">
      <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        {SERIES.filter((s) => s.key !== 'other' || hasOther).map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            {s.key === 'other' ? (
              <span className={`size-2 rounded-[2px] ${s.swatch}`} />
            ) : (
              <ProviderIcon kind={s.key} className="size-3.5" />
            )}
            {s.label}
            <span className="num text-foreground">{formatCost(totals[s.key])}</span>
          </span>
        ))}
        {average > 0 && (
          <span className="ml-auto flex items-center gap-1.5">
            <span className="w-3 border-t border-dashed border-foreground/50" />
            <span className="num">avg {formatCost(average)}/day</span>
          </span>
        )}
      </figcaption>

      <div style={{ height }} role="img" aria-label="Estimated cost per day; a table follows for screen readers">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={days} margin={{ top: 8, right: 2, bottom: 0, left: 0 }} barCategoryGap={thin ? 1 : '22%'}>
            <CartesianGrid vertical={false} stroke="var(--color-border)" strokeDasharray="3 4" />
            <XAxis
              dataKey="day"
              tickFormatter={(d: string) => formatShortDay(d)}
              tick={axis}
              tickLine={false}
              axisLine={{ stroke: 'var(--color-border-strong)' }}
              minTickGap={28}
              tickMargin={8}
            />
            <YAxis
              tickFormatter={(v: number) => formatCostShort(v)}
              tick={axis}
              tickLine={false}
              axisLine={false}
              width={48}
              tickCount={4}
            />
            <Tooltip
              content={(props) => <DayTooltip active={props.active} payload={props.payload} />}
              cursor={{ fill: 'var(--color-hover)', radius: 4 }}
              animationDuration={120}
              wrapperStyle={{ outline: 'none' }}
            />
            {average > 0 && (
              <ReferenceLine y={average} stroke="var(--color-foreground)" strokeOpacity={0.35} strokeDasharray="4 4" />
            )}
            <Bar
              dataKey="claude"
              stackId="cost"
              fill={SERIES[0].fill}
              animationDuration={600}
              animationEasing="ease-out"
            />
            <Bar
              dataKey="codex"
              stackId="cost"
              fill={SERIES[1].fill}
              radius={hasOther ? 0 : [3, 3, 0, 0]}
              animationDuration={600}
              animationEasing="ease-out"
            />
            {hasOther && (
              <Bar
                dataKey="other"
                stackId="cost"
                fill={SERIES[2].fill}
                radius={[3, 3, 0, 0]}
                animationDuration={600}
                animationEasing="ease-out"
              />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* Tables ignore a 1 px height: the wrapper hides it, so it never stretches the page. */}
      <div className="sr-only">
        <table>
          <caption>Estimated cost per day</caption>
          <thead>
            <tr>
              <th>Day</th>
              <th>Claude Code</th>
              <th>Codex</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day}>
                <td>{d.day}</td>
                <td>{formatCost(d.claude)}</td>
                <td>{formatCost(d.codex)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

/** The period's spend adding up, day after day: one soft iris area under a headline figure. */
export function Sparkline({ values, height = 36 }: { values: number[]; height?: number }) {
  const id = useId().replace(/:/g, '');
  let sum = 0;
  const data = values.map((value, i) => {
    sum += value;
    return { i, total: sum };
  });
  return (
    <div style={{ height }} aria-hidden="true" className="-mx-4 -mb-4">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={`spark-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-accent)" stopOpacity={0.3} />
              <stop offset="100%" stopColor="var(--color-accent)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area
            type="monotone"
            dataKey="total"
            stroke="var(--color-accent)"
            strokeWidth={1.5}
            fill={`url(#spark-${id})`}
            animationDuration={800}
            dot={false}
            activeDot={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** A share of the largest, as a thin bar behind a figure. */
export function ShareBar({ share, color = 'var(--color-accent)' }: { share: number; color?: string }) {
  return (
    <div className="h-1 overflow-hidden rounded-full bg-hover">
      <div
        className="draw-x h-full rounded-full"
        style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%`, background: color }}
      />
    </div>
  );
}
