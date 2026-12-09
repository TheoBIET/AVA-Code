import {
  ArrowDownRight,
  ArrowUpRight,
  Award,
  Bird,
  Bot,
  Calendar,
  Check,
  Factory,
  Flame,
  Footprints,
  Languages,
  Layers,
  type LucideIcon,
  Moon,
  Rocket,
  Timer,
  Trophy,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { type Project, type UsageReport, api } from '@/lib/api';
import { setSetting, useSettingValue } from '@/lib/appearance';
import { keep, peek } from '@/lib/cache';
import { formatCost } from '@/lib/format';
import {
  type Achievement,
  DAY_MS,
  STREAK_MINIMUM,
  XP_PER_TASK,
  achievements,
  dailyTotals,
  dayBefore,
  daysByProject,
  detailTotals,
  doneDates,
  hoursLabel,
  levelOf,
  mostProjectsInADay,
  streaks,
  weekOverWeek,
} from '@/lib/stats';
import { localDay } from '@/lib/timeTracking';

import { CompanionPanel } from './pets/CompanionPanel';
import { Tabs } from './Tabs';
import { UsageChart } from './UsageChart';

/** settings.json: the daily goal, in minutes. */
const GOAL_KEY = 'stats.dailyGoal';
const GOALS = [60, 120, 180, 240, 300, 360, 480];

/** Projects in a chart: the accent then the validated series, in this order; the rest fold into "Other". */
const SERIES = [
  { fill: 'var(--color-accent)', swatch: 'bg-accent' },
  { fill: 'var(--color-series-2)', swatch: 'bg-series-2' },
  { fill: 'var(--color-series-3)', swatch: 'bg-series-3' },
  { fill: 'var(--color-series-4)', swatch: 'bg-series-4' },
  { fill: 'var(--color-series-5)', swatch: 'bg-series-5' },
] as const;
const OTHER = { fill: 'var(--color-faint)', swatch: 'bg-faint' };

const shortDay = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const longDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const month = new Intl.DateTimeFormat('en-US', { month: 'short' });
const asDate = (day: string) => new Date(`${day}T12:00:00`);
const axis = { fontSize: 11, fill: 'var(--color-muted)' };

/**
 * The Home overview's game: today against a daily goal, the streak, a level that grows with the hours and the tasks
 * shipped, then where the time went (projects, languages, hours of the day, the year), the agents and the badges.
 * Every number comes from AVA's own records: time counts while AVA is in front and you are not idle.
 */
export function HomeStats({ projects, onOpen }: { projects: Project[]; onOpen: (id: string) => void }) {
  const goalValue = useSettingValue(GOAL_KEY);
  const goal = (typeof goalValue === 'number' && goalValue > 0 ? goalValue : 240) * 60;
  const [range, setRange] = useState<7 | 30>(7);
  const [usage, setUsage] = useState<UsageReport | null>(() => peek('home.usage'));
  useEffect(() => {
    void api.usageReport(30).then(
      (report) => setUsage(keep('home.usage', report)),
      () => {},
    );
  }, []);

  const stats = useMemo(() => {
    const totals = dailyTotals(projects);
    const streak = streaks(totals);
    const done = projects.flatMap((p) => doneDates(p.tasks));
    const allSeconds = [...totals.values()].reduce((a, b) => a + b, 0);
    const week = Array.from({ length: 7 }, (_, i) => dayBefore(6 - i));
    const level = levelOf(Math.floor(allSeconds / 60) + done.length * XP_PER_TASK);
    const badges = achievements({
      totals,
      best: streak.best,
      tasksDone: done.length,
      languages: detailTotals(projects, week, 'languages').size,
      hours: detailTotals(projects, [...totals.keys()], 'hours'),
      projectsInADay: mostProjectsInADay(projects),
      agentSessions: usage?.sessions ?? 0,
    });
    return { totals, streak, done, level, badges, wow: weekOverWeek(totals) };
  }, [projects, usage]);

  const today = stats.totals.get(localDay()) ?? 0;
  const empty = stats.totals.size === 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GoalTile today={today} goal={goal} />
        <StreakTile current={stats.streak.current} best={stats.streak.best} todayCounts={stats.streak.todayCounts} />
        <WeekTile totals={stats.totals} week={stats.wow.week} previous={stats.wow.previous} />
        <LevelTile level={stats.level} tasks={stats.done.length} />
      </div>

      <CompanionPanel />

      {empty ? (
        <p className="rounded-xl border border-dashed border-border px-5 py-6 text-center text-muted">
          Your stats start with your first minutes in a project: AVA counts the time it is in front and you are active,
          as WakaTime does.
        </p>
      ) : (
        <>
          <Panel
            title="Coding activity"
            aside={
              <Tabs
                label="Range"
                value={String(range)}
                onChange={(v) => setRange(v === '30' ? 30 : 7)}
                options={[
                  { id: '7', label: '7 days' },
                  { id: '30', label: '30 days' },
                ]}
              />
            }
          >
            <ProjectBars projects={projects} range={range} goal={goal} onOpen={onOpen} />
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Languages" aside={<span className="text-xs text-muted">last {range} days · editor</span>}>
              <LanguageBars projects={projects} range={range} />
            </Panel>
            <Panel title="Time of day" aside={<span className="text-xs text-muted">last {range} days</span>}>
              <HourBars projects={projects} range={range} />
            </Panel>
          </div>

          <Panel title="Last 12 months" aside={<HeatLegend />}>
            <YearHeatmap totals={stats.totals} />
          </Panel>
        </>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="Agents"
          aside={
            usage && (
              <span className="text-xs text-muted tabular-nums">
                {formatCost(usage.totals.cost)} · {usage.sessions} sessions · 30 days
              </span>
            )
          }
        >
          {usage ? (
            <UsageChart days={usage.days.slice(-14)} />
          ) : (
            <div className="h-60 animate-pulse rounded-lg bg-hover/60" />
          )}
        </Panel>
        <Panel title="Tasks shipped" aside={<span className="text-xs text-muted">moved to Done</span>}>
          <ShippedBars dates={stats.done} />
        </Panel>
      </div>

      <Panel
        title="Achievements"
        aside={
          <span className="text-xs text-muted tabular-nums">
            {stats.badges.filter((b) => b.progress === 1).length} / {stats.badges.length} earned
          </span>
        }
      >
        <ul className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-4">
          {stats.badges.map((badge) => (
            <Badge key={badge.id} badge={badge} />
          ))}
        </ul>
      </Panel>
    </div>
  );
}

function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-panel p-5">
      <header className="flex min-h-7 items-center justify-between gap-3">
        <h2 className="text-[13px] font-medium">{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

function Tile({ label, children, footer }: { label: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-border bg-panel p-4">
      <h2 className="text-xs font-medium text-muted">{label}</h2>
      {children}
      {footer && <div className="text-xs text-muted">{footer}</div>}
    </section>
  );
}

/** Today's time as a ring filling toward the daily goal; the goal is picked under it. */
function GoalTile({ today, goal }: { today: number; goal: number }) {
  const share = Math.min(1, today / goal);
  const reached = today >= goal;
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  return (
    <Tile
      label="Today"
      footer={
        <label className="flex items-center gap-1">
          Goal
          <select
            aria-label="Daily goal"
            value={goal / 60}
            onChange={(e) => void setSetting(GOAL_KEY, Number(e.target.value))}
            className="cursor-pointer rounded bg-transparent font-medium text-foreground outline-none hover:bg-hover"
          >
            {GOALS.map((g) => (
              <option key={g} value={g}>
                {hoursLabel(g * 60)}
              </option>
            ))}
          </select>
          a day
        </label>
      }
    >
      <div className="flex items-center gap-3.5">
        <svg
          viewBox="0 0 64 64"
          className="size-16 shrink-0 -rotate-90"
          role="img"
          aria-label={`${Math.round(share * 100)}% of the daily goal`}
        >
          <circle cx="32" cy="32" r={radius} fill="none" stroke="var(--color-hover)" strokeWidth="6" />
          <circle
            cx="32"
            cy="32"
            r={radius}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - share)}
            className="transition-[stroke-dashoffset] duration-700 ease-out"
          />
        </svg>
        <div className="flex min-w-0 flex-col">
          <span className="text-xl font-semibold tracking-[-0.02em] tabular-nums">{hoursLabel(today)}</span>
          <span className="flex items-center gap-1 text-xs text-muted">
            {reached ? (
              <>
                <Check className="size-3.5 text-accent" /> Goal reached
              </>
            ) : (
              `${Math.round(share * 100)}% of the goal`
            )}
          </span>
        </div>
      </div>
    </Tile>
  );
}

function StreakTile({ current, best, todayCounts }: { current: number; best: number; todayCounts: boolean }) {
  let hint = `${hoursLabel(STREAK_MINIMUM)} today keeps it going`;
  if (current === 0) hint = `${hoursLabel(STREAK_MINIMUM)} today starts one`;
  else if (todayCounts) hint = 'Today counts already';
  return (
    <Tile label="Streak" footer={`Best ${best} ${best === 1 ? 'day' : 'days'} · ${hint}`}>
      <div className="flex items-center gap-3">
        <span
          className={`grid size-12 shrink-0 place-items-center rounded-xl ${current > 0 ? 'bg-warning/12 text-warning' : 'bg-hover text-faint'}`}
        >
          <Flame className="size-6" strokeWidth={2.2} />
        </span>
        <span className="flex items-baseline gap-1.5">
          <span className="text-3xl font-semibold tracking-[-0.03em] tabular-nums">{current}</span>
          <span className="text-muted">{current === 1 ? 'day' : 'days'}</span>
        </span>
      </div>
    </Tile>
  );
}

/** The last seven days, a bar each, with the total against the week before. */
function WeekTile({ totals, week, previous }: { totals: Map<string, number>; week: number; previous: number }) {
  const days = Array.from({ length: 7 }, (_, i) => dayBefore(6 - i));
  const most = Math.max(1, ...days.map((d) => totals.get(d) ?? 0));
  const change = previous > 0 ? Math.round(((week - previous) / previous) * 100) : null;
  return (
    <Tile
      label="This week"
      footer={
        change === null ? (
          'Nothing the week before'
        ) : (
          <span className="flex items-center gap-1">
            {change >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
            <span className="font-medium text-foreground tabular-nums">{Math.abs(change)}%</span> vs the week before
          </span>
        )
      }
    >
      <div className="flex items-end justify-between gap-3">
        <span className="text-xl font-semibold tracking-[-0.02em] tabular-nums">{hoursLabel(week)}</span>
        <div className="flex h-10 items-end gap-[3px]" role="img" aria-label="Time per day this week">
          {days.map((d) => {
            const seconds = totals.get(d) ?? 0;
            return (
              <span
                key={d}
                title={`${longDay.format(asDate(d))}: ${hoursLabel(seconds)}`}
                className={`w-2 rounded-t-[3px] ${seconds > 0 ? 'bg-accent' : 'bg-hover'} ${d === localDay() ? '' : 'opacity-80'}`}
                style={{ height: `${Math.max(10, (seconds / most) * 100)}%` }}
              />
            );
          })}
        </div>
      </div>
    </Tile>
  );
}

function LevelTile({ level, tasks }: { level: ReturnType<typeof levelOf>; tasks: number }) {
  return (
    <Tile
      label="Level"
      footer={
        <span title={`A minute of work is 1 XP, a task moved to Done ${XP_PER_TASK}`}>
          {(level.span - level.into).toLocaleString('en-US')} XP to level {level.level + 1}
        </span>
      }
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center gap-3">
          <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent/15 text-lg font-semibold text-accent tabular-nums">
            {level.level}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{level.title}</span>
            <span className="text-xs text-muted tabular-nums">
              {level.xp.toLocaleString('en-US')} XP · {tasks} {tasks === 1 ? 'task' : 'tasks'} shipped
            </span>
          </span>
        </div>
        <div
          className="h-1.5 overflow-hidden rounded-full bg-hover"
          role="progressbar"
          aria-label="Progress to the next level"
          aria-valuenow={Math.round((level.into / level.span) * 100)}
        >
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-700 ease-out"
            style={{ width: `${(level.into / level.span) * 100}%` }}
          />
        </div>
      </div>
    </Tile>
  );
}

type DayRow = { day: string; total: number } & Record<string, number | string>;

/** Time per day, stacked by project (the five with the most time, then Other), with the daily goal as a line. */
function ProjectBars({
  projects,
  range,
  goal,
  onOpen,
}: {
  projects: Project[];
  range: number;
  goal: number;
  onOpen: (id: string) => void;
}) {
  const days = daysByProject(projects, range);
  const sums = new Map<string, number>();
  for (const d of days) for (const [id, s] of Object.entries(d.byProject)) sums.set(id, (sums.get(id) ?? 0) + s);
  // Colours follow the project, not its rank in this range: the order of the project list picks them.
  const ranked = projects.filter((p) => (sums.get(p.id) ?? 0) > 0);
  const top = [...ranked].sort((a, b) => (sums.get(b.id) ?? 0) - (sums.get(a.id) ?? 0)).slice(0, SERIES.length);
  const shown = projects.filter((p) => top.includes(p)).map((p, i) => ({ project: p, series: SERIES[i] ?? OTHER }));
  const hasOther = ranked.length > shown.length;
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
  const total = data.reduce((sum, d) => sum + d.total, 0);
  const best = data.reduce((a, b) => (b.total > a.total ? b : a), data[0] ?? { day: '', total: 0 });
  const keys = [
    ...shown.map((s) => ({ key: s.project.id, fill: s.series.fill })),
    ...(hasOther ? [{ key: 'other', fill: OTHER.fill }] : []),
  ];
  const name = (key: string) => projects.find((p) => p.id === key)?.name ?? 'Other';

  return (
    <figure className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <span className="text-2xl font-semibold tracking-[-0.02em] tabular-nums">{hoursLabel(total)}</span>
        <span className="text-xs text-muted">
          {hoursLabel(total / range)} a day on average
          {best.total > 0 && ` · best ${longDay.format(asDate(best.day))}, ${hoursLabel(best.total)}`}
        </span>
      </div>
      <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted">
        {shown.map(({ project, series }) => (
          <button
            key={project.id}
            type="button"
            onClick={() => onOpen(project.id)}
            className="flex items-center gap-1.5 hover:text-foreground"
          >
            <span className={`size-2 rounded-[2px] ${series.swatch}`} />
            {project.name}
            <span className="tabular-nums">{hoursLabel(sums.get(project.id) ?? 0)}</span>
          </button>
        ))}
        {hasOther && (
          <span className="flex items-center gap-1.5">
            <span className={`size-2 rounded-[2px] ${OTHER.swatch}`} />
            Other
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5">
          <span className="w-3 border-t border-dashed border-foreground/50" />
          daily goal
        </span>
      </figcaption>
      <div className="h-52" role="img" aria-label="Time per day by project; the table below lists it">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
            barCategoryGap={range > 7 ? 3 : '28%'}
          >
            <XAxis
              dataKey="day"
              tickFormatter={(d: string) => (range > 7 ? monthDay.format(asDate(d)) : shortDay.format(asDate(d)))}
              tick={axis}
              tickLine={false}
              axisLine={{ stroke: 'var(--color-border-strong)' }}
              minTickGap={24}
              tickMargin={8}
            />
            <YAxis
              tickFormatter={(v: number) => `${v} h`}
              tick={axis}
              tickLine={false}
              axisLine={false}
              width={36}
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
            <ReferenceLine y={goal / 3600} stroke="var(--color-foreground)" strokeOpacity={0.4} strokeDasharray="4 4" />
            {keys.map((k, i) => (
              <Bar
                key={k.key}
                dataKey={k.key}
                stackId="time"
                fill={k.fill}
                stroke="var(--color-panel)"
                strokeWidth={1}
                radius={i === keys.length - 1 ? [4, 4, 0, 0] : 0}
                animationDuration={600}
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
              <td>{hoursLabel(d.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

function ChartTip({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-w-44 flex-col gap-1.5 rounded-lg border border-border-strong bg-panel px-3 py-2.5 text-xs shadow-[0_8px_24px_rgb(0_0_0/0.22)]">
      <span className="font-medium">{title}</span>
      {children}
    </div>
  );
}

function TipRow({ color, label, value }: { color: string; label: string; value: string }) {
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

const rangeDays = (range: number) => Array.from({ length: range }, (_, i) => dayBefore(i));

/** The languages edited in the range, as WakaTime lists them: a bar, a share, a duration. */
function LanguageBars({ projects, range }: { projects: Project[]; range: number }) {
  const totals = detailTotals(projects, rangeDays(range), 'languages');
  const sorted = [...totals].sort((a, b) => b[1] - a[1]);
  const all = sorted.reduce((sum, [, s]) => sum + s, 0);
  if (all === 0)
    return <p className="text-[13px] text-muted">Open files in the Code tab: the time goes to their language.</p>;
  const top = sorted.slice(0, 6);
  const rest = sorted.slice(6).reduce((sum, [, s]) => sum + s, 0);
  const rows: [string, number][] = rest > 0 ? [...top, ['Other', rest]] : top;
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map(([name, seconds], i) => (
        <li key={name} className="grid grid-cols-[7rem_1fr_3rem_3.5rem] items-center gap-3 text-[13px]">
          <span className="truncate">{name}</span>
          <span className="h-2 overflow-hidden rounded-full bg-hover">
            <span
              className={`block h-full rounded-full ${i >= top.length ? 'bg-faint' : 'bg-accent'}`}
              style={{ width: `${Math.max(2, (seconds / all) * 100)}%`, opacity: i >= top.length ? 1 : 1 - i * 0.11 }}
            />
          </span>
          <span className="text-right text-xs text-muted tabular-nums">{Math.round((seconds / all) * 100)}%</span>
          <span className="text-right text-xs text-muted tabular-nums">{hoursLabel(seconds)}</span>
        </li>
      ))}
    </ul>
  );
}

/** When the time goes, hour by hour, with the busiest hour named. */
function HourBars({ projects, range }: { projects: Project[]; range: number }) {
  const totals = detailTotals(projects, rangeDays(range), 'hours');
  const data = Array.from({ length: 24 }, (_, h) => ({ hour: h, hours: (totals.get(String(h)) ?? 0) / 3600 }));
  const peak = data.reduce((a, b) => (b.hours > a.hours ? b : a), data[0] ?? { hour: 0, hours: 0 });
  if (peak.hours === 0)
    return <p className="text-[13px] text-muted">The hours fill in as you work: AVA notes when your time happens.</p>;
  const label = (h: number) => `${String(h).padStart(2, '0')}:00`;
  let when = 'night';
  if (peak.hour >= 5 && peak.hour < 12) when = 'morning';
  else if (peak.hour >= 12 && peak.hour < 18) when = 'afternoon';
  else if (peak.hour >= 18 && peak.hour < 23) when = 'evening';
  return (
    <figure className="flex flex-col gap-3">
      <figcaption className="text-xs text-muted">
        Most active around <span className="font-medium text-foreground">{label(peak.hour)}</span> · a {when} person
      </figcaption>
      <div className="h-40" role="img" aria-label={`Time by hour of the day; most around ${label(peak.hour)}`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} barCategoryGap={2}>
            <XAxis
              dataKey="hour"
              tickFormatter={(h: number) => label(h)}
              ticks={[0, 6, 12, 18, 23]}
              tick={axis}
              tickLine={false}
              axisLine={{ stroke: 'var(--color-border-strong)' }}
              tickMargin={8}
            />
            <YAxis hide />
            <Tooltip
              cursor={{ fill: 'var(--color-hover)', radius: 3 }}
              animationDuration={120}
              wrapperStyle={{ outline: 'none' }}
              content={(props) => {
                const row = data.find((d) => d.hour === props.label);
                if (!props.active || !row) return null;
                return (
                  <ChartTip title={`${label(row.hour)} – ${label((row.hour + 1) % 24)}`}>
                    <TipRow color="var(--color-accent)" label="Time" value={hoursLabel(row.hours * 3600)} />
                  </ChartTip>
                );
              }}
            />
            <Bar dataKey="hours" fill="var(--color-accent)" radius={[3, 3, 0, 0]} animationDuration={600} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

const HEAT = ['bg-hover', 'bg-accent/25', 'bg-accent/45', 'bg-accent/70', 'bg-accent'];

function heatStep(seconds: number): number {
  if (seconds <= 0) return 0;
  if (seconds < 3600) return 1;
  if (seconds < 3 * 3600) return 2;
  if (seconds < 5 * 3600) return 3;
  return 4;
}

function HeatLegend() {
  return (
    <span className="flex items-center gap-1 text-xs text-muted">
      Less
      {HEAT.map((c) => (
        <span key={c} className={`size-2.5 rounded-[3px] ${c}`} />
      ))}
      More
    </span>
  );
}

/** A year of days, a square each, darker with more time: the streaks show themselves. */
function YearHeatmap({ totals }: { totals: Map<string, number> }) {
  const [hovered, setHovered] = useState<{ day: string; x: number; y: number; size: number } | null>(null);
  // 53 weeks ending this week; weeks start on Monday.
  const today = new Date();
  const start = new Date(today);
  start.setDate(today.getDate() - ((today.getDay() + 6) % 7) - 52 * 7);
  const weeks = Array.from({ length: 53 }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const date = new Date(start.getTime() + (w * 7 + d) * DAY_MS);
      date.setHours(12);
      return date > today ? null : localDay(date);
    }),
  );
  const active = [...totals.entries()].filter(([day, s]) => s >= STREAK_MINIMUM && day >= (weeks[0]?.[0] ?? '')).length;
  const yearTotal = [...totals.entries()]
    .filter(([day]) => day >= (weeks[0]?.[0] ?? ''))
    .reduce((a, [, s]) => a + s, 0);
  return (
    <div data-heatmap className="relative flex flex-col gap-3" onMouseLeave={() => setHovered(null)}>
      <div className="flex gap-6 text-xs text-muted">
        <span>
          <span className="font-medium text-foreground tabular-nums">{hoursLabel(yearTotal)}</span> in 12 months
        </span>
        <span>
          <span className="font-medium text-foreground tabular-nums">{active}</span> active days
        </span>
      </div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[44rem] grid-flow-col grid-cols-[repeat(53,minmax(0,1fr))] grid-rows-[auto_repeat(7,auto)] gap-[3px]">
          {weeks.map((week, w) => {
            const first = week[0];
            const showMonth = first !== null && first !== undefined && asDate(first).getDate() <= 7;
            return (
              <div key={first ?? w} className="contents">
                <span className="h-4 text-[10px] leading-4 whitespace-nowrap text-muted">
                  {showMonth && first ? month.format(asDate(first)) : ''}
                </span>
                {week.map((day, d) =>
                  day ? (
                    <span
                      key={day}
                      aria-label={`${day}: ${hoursLabel(totals.get(day) ?? 0)}`}
                      onMouseEnter={(e) => {
                        const box = e.currentTarget.closest('[data-heatmap]')?.getBoundingClientRect();
                        const cell = e.currentTarget.getBoundingClientRect();
                        setHovered({
                          day,
                          x: cell.left - (box?.left ?? 0),
                          y: cell.top - (box?.top ?? 0),
                          size: cell.width,
                        });
                      }}
                      className={`aspect-square rounded-[3px] ${HEAT[heatStep(totals.get(day) ?? 0)]} ${day === localDay() ? 'ring-1 ring-foreground/40' : ''}`}
                    />
                  ) : (
                    <span key={`empty-${String(d)}`} className="aspect-square" />
                  ),
                )}
              </div>
            );
          })}
        </div>
      </div>
      {hovered && (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md border border-border-strong bg-panel px-2.5 py-1.5 text-xs whitespace-nowrap shadow-[0_8px_24px_rgb(0_0_0/0.22)]"
          style={{ left: hovered.x + hovered.size / 2, top: hovered.y - 6 }}
        >
          <span className="font-medium">{hoursLabel(totals.get(hovered.day) ?? 0)}</span>
          <span className="text-muted"> · {longDay.format(asDate(hovered.day))}</span>
        </div>
      )}
    </div>
  );
}

/** Tasks moved to Done over two weeks. */
function ShippedBars({ dates }: { dates: number[] }) {
  const days = Array.from({ length: 14 }, (_, i) => dayBefore(13 - i));
  const counts = new Map<string, number>();
  for (const at of dates) {
    const day = localDay(new Date(at));
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const data = days.map((day) => ({ day, tasks: counts.get(day) ?? 0 }));
  const week = data.slice(-7).reduce((a, d) => a + d.tasks, 0);
  if (dates.length === 0)
    return <p className="text-[13px] text-muted">Move a task to Done on a board: every one counts here, and for XP.</p>;
  return (
    <figure className="flex flex-col gap-3">
      <figcaption className="flex items-baseline gap-2">
        <span className="text-2xl font-semibold tracking-[-0.02em] tabular-nums">{week}</span>
        <span className="text-xs text-muted">this week · {dates.length} in all</span>
      </figcaption>
      <div className="h-44" role="img" aria-label="Tasks moved to Done per day over two weeks">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} barCategoryGap="24%">
            <XAxis
              dataKey="day"
              tickFormatter={(d: string) => monthDay.format(asDate(d))}
              tick={axis}
              tickLine={false}
              axisLine={{ stroke: 'var(--color-border-strong)' }}
              minTickGap={24}
              tickMargin={8}
            />
            <YAxis allowDecimals={false} tick={axis} tickLine={false} axisLine={false} width={24} tickCount={3} />
            <Tooltip
              cursor={{ fill: 'var(--color-hover)', radius: 4 }}
              animationDuration={120}
              wrapperStyle={{ outline: 'none' }}
              content={(props) => {
                const row = data.find((d) => d.day === props.label);
                if (!props.active || !row) return null;
                return (
                  <ChartTip title={longDay.format(asDate(row.day))}>
                    <TipRow color="var(--color-accent)" label="Tasks done" value={String(row.tasks)} />
                  </ChartTip>
                );
              }}
            />
            <Bar dataKey="tasks" fill="var(--color-accent)" radius={[4, 4, 0, 0]} animationDuration={600} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

const BADGE_ICONS: Record<string, LucideIcon> = {
  'first-hour': Footprints,
  marathon: Timer,
  'week-streak': Flame,
  'month-streak': Trophy,
  century: Award,
  shipper: Rocket,
  factory: Factory,
  polyglot: Languages,
  'night-owl': Moon,
  'early-bird': Bird,
  juggler: Layers,
  conductor: Bot,
};

function Badge({ badge }: { badge: Achievement }) {
  const Icon = BADGE_ICONS[badge.id] ?? Calendar;
  const earned = badge.progress === 1;
  return (
    <li
      className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 ${earned ? 'border-accent/40 bg-accent/[0.06]' : 'border-border'}`}
      title={badge.goal}
    >
      <span
        className={`grid size-9 shrink-0 place-items-center rounded-lg ${earned ? 'bg-accent text-on-accent' : 'bg-hover text-faint'}`}
      >
        <Icon className="size-[18px]" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={`truncate text-[13px] font-medium ${earned ? '' : 'text-muted'}`}>{badge.name}</span>
        {earned ? (
          <span className="truncate text-xs text-muted">{badge.goal}</span>
        ) : (
          <span className="flex items-center gap-2">
            <span className="h-1 flex-1 overflow-hidden rounded-full bg-hover">
              <span className="block h-full rounded-full bg-faint" style={{ width: `${badge.progress * 100}%` }} />
            </span>
            <span className="shrink-0 text-[11px] text-muted tabular-nums">{badge.detail}</span>
          </span>
        )}
      </span>
    </li>
  );
}
