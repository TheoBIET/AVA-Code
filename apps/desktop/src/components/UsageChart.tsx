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

import type { UsageReport } from '@/lib/api';
import { formatCost } from '@/lib/format';

const SERIES = [
  { key: 'claude', label: 'Claude Code', fill: 'var(--color-series-claude)', swatch: 'bg-series-claude' },
  { key: 'codex', label: 'Codex', fill: 'var(--color-series-codex)', swatch: 'bg-series-codex' },
] as const;

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const asDate = (date: string) => new Date(`${date}T12:00:00`);

type Row = UsageReport['days'][number];

/** The hovered day: its date, each agent's cost and the total. */
function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && 'date' in value && 'claude' in value && 'codex' in value;
}

function DayTooltip({ active, payload }: { active?: boolean; payload?: readonly { payload?: unknown }[] }) {
  const row: unknown = payload?.[0]?.payload;
  if (!active || !isRow(row)) return null;
  const total = row.claude + row.codex;
  return (
    <div className="flex min-w-44 flex-col gap-1.5 rounded-lg border border-border-strong bg-panel px-3 py-2.5 text-xs shadow-[0_8px_24px_rgb(0_0_0/0.22)]">
      <span className="font-medium">{weekday.format(asDate(row.date))}</span>
      {SERIES.map((s) => (
        <span key={s.key} className="flex items-center gap-1.5 text-muted">
          <span className={`size-2 rounded-[2px] ${s.swatch}`} />
          {s.label}
          <span className="ml-auto pl-4 text-foreground tabular-nums">{formatCost(row[s.key])}</span>
        </span>
      ))}
      <span className="mt-0.5 flex border-t border-border pt-1.5 text-muted">
        Total
        <span className="ml-auto font-medium text-foreground tabular-nums">{formatCost(total)}</span>
      </span>
    </div>
  );
}

const axis = { fontSize: 11, fill: 'var(--color-muted)' };

/** Estimated cost per day, Claude Code and Codex stacked, with the period's average. Hover a day for its numbers. */
export function UsageChart({ days }: { days: UsageReport['days'] }) {
  const average = days.length > 0 ? days.reduce((sum, d) => sum + d.claude + d.codex, 0) / days.length : 0;
  const thin = days.length > 45;

  return (
    <figure className="flex flex-col gap-3">
      <figcaption className="flex items-center gap-4 text-xs text-muted">
        <span className="font-medium text-foreground">Estimated cost per day</span>
        {SERIES.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span className={`size-2 rounded-[2px] ${s.swatch}`} />
            {s.label}
          </span>
        ))}
        {average > 0 && (
          <span className="ml-auto flex items-center gap-1.5">
            <span className="w-3 border-t border-dashed border-foreground/50" />
            avg {formatCost(average)}
          </span>
        )}
      </figcaption>

      <div className="h-52" role="img" aria-label="Estimated cost per day; the table below lists the totals">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={days} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap={thin ? 1 : '18%'}>
            <CartesianGrid vertical={false} stroke="var(--color-border)" strokeDasharray="3 4" />
            <XAxis
              dataKey="date"
              tickFormatter={(d: string) => day.format(asDate(d))}
              tick={axis}
              tickLine={false}
              axisLine={{ stroke: 'var(--color-border-strong)' }}
              minTickGap={32}
              tickMargin={8}
            />
            <YAxis
              tickFormatter={(v: number) => formatCost(v)}
              tick={axis}
              tickLine={false}
              axisLine={false}
              width={52}
              tickCount={4}
            />
            <Tooltip
              content={(props) => <DayTooltip active={props.active} payload={props.payload} />}
              cursor={{ fill: 'var(--color-hover)', radius: 4 }}
              animationDuration={120}
              wrapperStyle={{ outline: 'none' }}
            />
            {average > 0 && (
              <ReferenceLine y={average} stroke="var(--color-foreground)" strokeOpacity={0.4} strokeDasharray="4 4" />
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
              radius={[4, 4, 0, 0]}
              animationDuration={600}
              animationEasing="ease-out"
            />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <table className="sr-only">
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
            <tr key={d.date}>
              <td>{d.date}</td>
              <td>{formatCost(d.claude)}</td>
              <td>{formatCost(d.codex)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** The period's spend adding up, day after day: one soft area under the headline figure. */
export function CumulativeArea({ days }: { days: UsageReport['days'] }) {
  let sum = 0;
  const data = days.map((d) => {
    sum += d.claude + d.codex;
    return { date: d.date, total: sum };
  });
  return (
    <div className="h-14" aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="ava-cumulative" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-accent)" stopOpacity={0.35} />
              <stop offset="100%" stopColor="var(--color-accent)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area
            type="monotone"
            dataKey="total"
            stroke="var(--color-accent)"
            strokeWidth={2}
            fill="url(#ava-cumulative)"
            isAnimationActive
            animationDuration={800}
            dot={false}
            activeDot={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
