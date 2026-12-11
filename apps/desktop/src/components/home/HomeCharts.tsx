import { type ReactNode, useId } from 'react';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import type { Project } from '@/lib/api';
import { DAY_MS, STREAK_MINIMUM, daysByProject, hoursLabel } from '@/lib/stats';
import { localDay } from '@/lib/timeTracking';

import { useMounted } from '../profile/ProfileWidgets';
import { OTHER_FILL, seriesOf } from './homeData';

export const shortDay = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
export const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
export const longDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const month = new Intl.DateTimeFormat('en-US', { month: 'short' });
export const asDate = (day: string) => new Date(`${day}T12:00:00`);
const axis = { fontSize: 10.5, fill: 'var(--color-faint)' };

/** A chart's tooltip: glass, as everything that floats. */
export function ChartTip({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="glass relative flex min-w-44 flex-col gap-1.5 rounded-control px-3 py-2.5 text-xs glass-strong">
      <span className="font-medium">{title}</span>
      {children}
    </div>
  );
}

export function TipRow({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <span className="flex items-center gap-1.5 text-muted">
      <span className="size-2 rounded-[2px]" style={{ background: color }} />
      {label}
      <span className="ml-auto pl-4 text-foreground tabular-nums">{value}</span>
    </span>
  );
}

function TipTotal({ value }: { value: string }) {
  return (
    <span className="mt-0.5 flex border-t border-border pt-1.5 text-muted">
      Total
      <span className="ml-auto font-medium text-foreground tabular-nums">{value}</span>
    </span>
  );
}

type DayRow = { day: string; total: number } & Record<string, number | string>;

/** Time per day, stacked by project: the five first projects in their colours, the rest in "Other". */
export function projectBars(projects: Project[], range: number) {
  const days = daysByProject(projects, range);
  const sums = new Map<string, number>();
  for (const d of days) for (const [id, s] of Object.entries(d.byProject)) sums.set(id, (sums.get(id) ?? 0) + s);
  const shown = projects
    .filter((p) => (sums.get(p.id) ?? 0) > 0 && seriesOf(projects, p.id) !== OTHER_FILL)
    .map((p) => ({ project: p, fill: seriesOf(projects, p.id) }));
  const hasOther = [...sums.entries()].some(([id, s]) => s > 0 && !shown.some((x) => x.project.id === id));
  const data: DayRow[] = days.map((d) => {
    const row: DayRow = { day: d.day, total: 0 };
    let other = 0;
    for (const [id, seconds] of Object.entries(d.byProject)) {
      if (shown.some((s) => s.project.id === id)) row[id] = seconds / 3600;
      else other += seconds;
      row.total += seconds;
    }
    if (hasOther) row.other = other / 3600;
    return row;
  });
  const keys = [
    ...shown.map((s) => ({ key: s.project.id, fill: s.fill })),
    ...(hasOther ? [{ key: 'other', fill: OTHER_FILL }] : []),
  ];
  const total = data.reduce((sum, d) => sum + d.total, 0);
  return { shown, hasOther, data, keys, sums, total };
}

/** The legend (each project's time, a link to it), then the bars, with the daily goal as a dashed line. */
export function ProjectBars({
  bars,
  projects,
  range,
  goal,
  onOpen,
}: {
  bars: ReturnType<typeof projectBars>;
  projects: Project[];
  range: number;
  goal: number;
  onOpen?: (id: string) => void;
}) {
  const { shown, hasOther, data, keys, sums } = bars;
  const name = (key: string) => projects.find((p) => p.id === key)?.name ?? 'Other';
  return (
    <figure className="flex min-h-0 flex-1 flex-col gap-2">
      <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        {shown.map(({ project, fill }) => (
          <button
            key={project.id}
            type="button"
            title={`Open ${project.name}`}
            disabled={!onOpen}
            onClick={() => onOpen?.(project.id)}
            className="flex items-center gap-1.5 rounded-chip transition-colors duration-[120ms] enabled:hover:text-foreground"
          >
            <span className="size-2 rounded-[2px]" style={{ background: fill }} />
            {project.name}
            <span className="num font-medium text-foreground">{hoursLabel(sums.get(project.id) ?? 0)}</span>
          </button>
        ))}
        {hasOther && (
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-[2px]" style={{ background: OTHER_FILL }} />
            Other
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5 text-faint">
          <span className="w-3 border-t border-dashed border-faint" />
          {hoursLabel(goal)} goal
        </span>
      </figcaption>
      <div className="min-h-0 flex-1" role="img" aria-label="Time per day by project; the table below lists it">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 6, right: 0, bottom: 0, left: 0 }}
            barCategoryGap={range > 7 ? 3 : '30%'}
          >
            <CartesianGrid vertical={false} stroke="var(--color-border)" />
            <XAxis
              dataKey="day"
              tickFormatter={(d: string) => (range > 7 ? monthDay.format(asDate(d)) : shortDay.format(asDate(d)))}
              tick={axis}
              tickLine={false}
              axisLine={false}
              minTickGap={24}
              tickMargin={8}
            />
            <YAxis
              tickFormatter={(v: number) => `${v} h`}
              tick={axis}
              tickLine={false}
              axisLine={false}
              width={30}
              tickCount={4}
              allowDecimals={false}
            />
            <Tooltip
              cursor={{ fill: 'var(--color-hover)', radius: 4 }}
              animationDuration={120}
              wrapperStyle={{ outline: 'none' }}
              content={(props) => {
                const r = data.find((d) => d.day === props.label);
                if (!props.active || !r) return null;
                return (
                  <ChartTip title={longDay.format(asDate(r.day))}>
                    {keys
                      .filter((k) => Number(r[k.key] ?? 0) > 0)
                      .map((k) => (
                        <TipRow
                          key={k.key}
                          color={k.fill}
                          label={name(k.key)}
                          value={hoursLabel(Number(r[k.key]) * 3600)}
                        />
                      ))}
                    <TipTotal value={hoursLabel(r.total)} />
                  </ChartTip>
                );
              }}
            />
            <ReferenceLine y={goal / 3600} stroke="var(--color-border-strong)" strokeDasharray="3 4" />
            {keys.map((k) => (
              <Bar
                key={k.key}
                dataKey={k.key}
                stackId="time"
                fill={k.fill}
                stroke="var(--color-panel)"
                strokeWidth={2}
                radius={4}
                animationDuration={700}
                animationEasing="ease-out"
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <table className="sr-only">
        <caption>Time per day by project</caption>
        <tbody>
          {data.map((d) => (
            <tr key={d.day}>
              <td>{d.day}</td>
              {keys.map((k) => (
                <td key={k.key}>
                  {name(k.key)}: {hoursLabel(Number(d[k.key] ?? 0) * 3600)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** Bars drawn in plain SVG for the small tiles: a day each, the newest last; `highlight` marks one in the accent. */
export function MiniBars({
  values,
  labels,
  highlight,
  format,
  className = '',
}: {
  values: number[];
  labels: string[];
  highlight?: number;
  format: (value: number) => string;
  className?: string;
}) {
  const ready = useMounted();
  const most = Math.max(...values, 0) || 1;
  const fill = (v: number, i: number) => {
    if (i === highlight) return 'bg-accent';
    return v > 0 ? 'bg-foreground/30' : 'bg-hover';
  };
  return (
    <div
      className={`flex items-end gap-[3px] ${className}`}
      role="img"
      aria-label={values.map((v, i) => `${labels[i] ?? ''}: ${format(v)}`).join(', ')}
    >
      {values.map((v, i) => (
        <span
          key={labels[i] ?? i}
          title={`${labels[i] ?? ''}: ${format(v)}`}
          className={`min-w-0 flex-1 rounded-[3px] transition-[height] duration-700 ease-[var(--ease-out-soft)] ${fill(v, i)}`}
          style={{ height: ready ? `${Math.max(v > 0 ? 8 : 4, (v / most) * 100)}%` : '4%' }}
        />
      ))}
    </div>
  );
}

/** A project's last two weeks as a line, in its colour, the last day marked. */
export function Sparkline({ values, color }: { values: number[]; color: string }) {
  const w = 84;
  const h = 26;
  const most = Math.max(...values, 0) || 1;
  const points = values.map((v, i) => [(i / Math.max(1, values.length - 1)) * w, h - 3 - (v / most) * (h - 6)]);
  const line = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x?.toFixed(1)} ${y?.toFixed(1)}`).join('');
  const last = points.at(-1) ?? [w, h];
  const id = `spark${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox={`-2 0 ${w + 4} ${h}`} className="h-[26px] w-[88px] shrink-0 overflow-visible" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.24" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line}L${w} ${h}L0 ${h}Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r={2.75} fill={color} stroke="var(--color-panel)" strokeWidth={1.5} />
    </svg>
  );
}

/** The heatmap's sequential ramp: one hue, the accent, from the plate to full. */
const HEAT = [
  'var(--color-hover)',
  'color-mix(in oklch, var(--color-accent) 30%, var(--color-panel))',
  'color-mix(in oklch, var(--color-accent) 55%, var(--color-panel))',
  'color-mix(in oklch, var(--color-accent) 78%, var(--color-panel))',
  'var(--color-accent)',
];

function heatStep(seconds: number): number {
  if (seconds <= 0) return 0;
  if (seconds < 3600) return 1;
  if (seconds < 3 * 3600) return 2;
  if (seconds < 5 * 3600) return 3;
  return 4;
}

export function HeatLegend() {
  return (
    <span className="flex items-center gap-1 text-[11px] text-faint">
      Less
      {HEAT.map((c) => (
        <span key={c} className="size-2.5 rounded-[3px]" style={{ background: c }} />
      ))}
      More
    </span>
  );
}

/** The 53 weeks ending this one, Monday first; days to come are `null`. */
export function yearWeeks(): (string | null)[][] {
  const today = new Date();
  const start = new Date(today);
  start.setDate(today.getDate() - ((today.getDay() + 6) % 7) - 52 * 7);
  return Array.from({ length: 53 }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const date = new Date(start.getTime() + (w * 7 + d) * DAY_MS);
      date.setHours(12);
      return date > today ? null : localDay(date);
    }),
  );
}

/** A year of days, a square each, deeper with more time: the streaks show themselves. Scales to its tile. */
export function YearHeatmap({
  totals,
  weeks,
  onHover,
}: {
  totals: Map<string, number>;
  weeks: (string | null)[][];
  onHover: (day: string | null) => void;
}) {
  const cell = 11;
  const gap = 3;
  const head = 14;
  const today = localDay();
  const months: { x: number; label: string }[] = [];
  weeks.forEach((week, x) => {
    const first = week[0];
    if (!first || asDate(first).getDate() > 7 || x > weeks.length - 3) return;
    months.push({ x: x * (cell + gap), label: month.format(asDate(first)) });
  });
  return (
    <svg
      role="img"
      aria-label="Time per day over the last twelve months"
      viewBox={`0 -${head} ${weeks.length * (cell + gap) - gap} ${7 * (cell + gap) - gap + head}`}
      preserveAspectRatio="xMidYMid meet"
      className="min-h-0 w-full flex-1"
      onMouseLeave={() => onHover(null)}
    >
      {months.map((m) => (
        <text key={m.x} x={m.x} y={-5} className="fill-faint text-[9.5px]">
          {m.label}
        </text>
      ))}
      {weeks.map((week, x) =>
        week.map((day, y) =>
          day ? (
            <rect
              key={day}
              x={x * (cell + gap)}
              y={y * (cell + gap)}
              width={cell}
              height={cell}
              rx={2.5}
              fill={HEAT[heatStep(totals.get(day) ?? 0)]}
              stroke={day === today ? 'var(--color-foreground)' : undefined}
              strokeOpacity={0.5}
              strokeWidth={day === today ? 1 : 0}
              onMouseEnter={() => onHover(day)}
            />
          ) : null,
        ),
      )}
    </svg>
  );
}

/** Active days and hours in the 53 weeks shown. */
export function yearSums(totals: Map<string, number>, weeks: (string | null)[][]) {
  const from = weeks[0]?.[0] ?? '';
  const inYear = [...totals.entries()].filter(([day]) => day >= from);
  return {
    hours: inYear.reduce((a, [, s]) => a + s, 0),
    active: inYear.filter(([, s]) => s >= STREAK_MINIMUM).length,
  };
}
