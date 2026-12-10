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
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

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
import { Meter, PLATE, SectionHead } from './Plates';
import { projectColor } from './ProjectBanner';
import { Tabs } from './Tabs';
import { UsageChart } from './UsageChart';

/** settings.json: the daily goal, in minutes. */
const GOAL_KEY = 'stats.dailyGoal';
const GOALS = [60, 120, 180, 240, 300, 360, 480];

/** Projects in the activity chart: each in its own colour, the one that lights the window; the rest fold into "Other". */
const MOST_SERIES = 5;
const OTHER_FILL = 'var(--color-faint)';

const shortDay = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const longDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const month = new Intl.DateTimeFormat('en-US', { month: 'short' });
const asDate = (day: string) => new Date(`${day}T12:00:00`);
const axis = { fontSize: 10.5, fill: 'var(--color-faint)' };

/** The daily goal, in seconds, as settings.json has it (4 h by default). */
function useGoal(): number {
  const value = useSettingValue(GOAL_KEY);
  return (typeof value === 'number' && value > 0 ? value : 240) * 60;
}

/** Every number comes from AVA's own records: time counts while AVA is in front and you are not idle. */
function useTimeStats(projects: Project[]) {
  return useMemo(() => {
    const totals = dailyTotals(projects);
    const done = projects.flatMap((p) => doneDates(p.tasks));
    const allSeconds = [...totals.values()].reduce((a, b) => a + b, 0);
    return {
      totals,
      streak: streaks(totals),
      done,
      level: levelOf(Math.floor(allSeconds / 60) + done.length * XP_PER_TASK),
      wow: weekOverWeek(totals),
    };
  }, [projects]);
}

/**
 * The Home's game in one strip: today against a daily goal (picked right there), the streak, this week against the
 * last, and a level that grows with the hours and the tasks shipped.
 */
export function HomeStatStrip({ projects }: { projects: Project[] }) {
  const goal = useGoal();
  const stats = useTimeStats(projects);
  const today = stats.totals.get(localDay()) ?? 0;
  const { current, best, todayCounts } = stats.streak;
  const { week, previous } = stats.wow;
  const change = previous > 0 ? Math.round(((week - previous) / previous) * 100) : null;
  const { level } = stats;

  let streakNote = `Best ${best} ${best === 1 ? 'day' : 'days'}`;
  if (current === 0) streakNote = `${hoursLabel(STREAK_MINIMUM)} today starts one`;
  else if (current >= best)
    streakNote = todayCounts ? 'Your best so far' : `Your best · ${hoursLabel(STREAK_MINIMUM)} keeps it`;
  else if (!todayCounts) streakNote = `${streakNote} · ${hoursLabel(STREAK_MINIMUM)} today keeps it`;

  return (
    <div className={`${PLATE} grid grid-cols-2 overflow-hidden @2xl:grid-cols-4`}>
      <Stat label="Today" value={hoursLabel(today)}>
        <span className="flex items-center gap-1 text-faint">
          {today >= goal ? (
            <>
              <Check className="size-3.5 text-success" /> Goal reached ·
            </>
          ) : (
            'of a'
          )}
          <select
            aria-label="Daily goal"
            value={goal / 60}
            onChange={(e) => void setSetting(GOAL_KEY, Number(e.target.value))}
            className="-mx-0.5 appearance-none rounded-chip bg-transparent px-0.5 text-muted underline decoration-dotted underline-offset-2 outline-none hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
          >
            {GOALS.map((g) => (
              <option key={g} value={g}>
                {hoursLabel(g * 60)}
              </option>
            ))}
          </select>
          goal
        </span>
        <div className="mt-2">
          <Meter share={today / goal} label="Today against the daily goal" />
        </div>
      </Stat>
      <Stat label="Streak" value={`${current} ${current === 1 ? 'day' : 'days'}`}>
        <span className="text-faint">{streakNote}</span>
      </Stat>
      <Stat label="This week" value={hoursLabel(week)}>
        {change === null ? (
          <span className="text-faint">Nothing the week before</span>
        ) : (
          <span className={`flex items-center gap-1 ${change >= 0 ? 'text-success' : 'text-muted'}`}>
            {change >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
            <span className="num">
              {Math.abs(change)}% {change >= 0 ? 'on' : 'under'} last week
            </span>
          </span>
        )}
      </Stat>
      <Stat
        label={`Level ${level.level} · ${level.title}`}
        value={`${level.xp.toLocaleString('en-US')} XP`}
        title={`A minute of work is 1 XP, a task moved to Done ${XP_PER_TASK}. ${stats.done.length} ${stats.done.length === 1 ? 'task' : 'tasks'} shipped.`}
      >
        <span className="num text-faint">
          {(level.span - level.into).toLocaleString('en-US')} XP to level {level.level + 1}
        </span>
        <div className="mt-2">
          <Meter share={level.into / level.span} accent label="Progress to the next level" />
        </div>
      </Stat>
    </div>
  );
}

/** One figure of the strip; a hairline to its left and above parts it from its neighbours wherever it wraps. */
function Stat({
  label,
  value,
  title,
  children,
}: {
  label: string;
  value: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <section
      title={title}
      className="flex min-w-0 flex-col gap-0.5 px-[18px] pt-3.5 pb-4 text-xs shadow-[-1px_0_0_var(--color-border),0_-1px_0_var(--color-border)]"
    >
      <h3 className="truncate text-muted">{label}</h3>
      <span className="num text-[20px] leading-7 font-semibold tracking-[-0.01em]">{value}</span>
      {children}
    </section>
  );
}

/**
 * Where the time went, below what needs you: a bar a day by project, then, quieter, the companion, the languages,
 * the hours of the day, the year, the agents' usage, the tasks shipped and the badges.
 */
export function HomeActivity({ projects, onOpen }: { projects: Project[]; onOpen: (id: string) => void }) {
  const goal = useGoal();
  const [range, setRange] = useState<7 | 30>(7);
  const [usage, setUsage] = useState<UsageReport | null>(() => peek('home.usage'));
  useEffect(() => {
    void api.usageReport(30).then(
      (report) => setUsage(keep('home.usage', report)),
      () => {},
    );
  }, []);
  const stats = useTimeStats(projects);
  const badges = useMemo(() => {
    const week = Array.from({ length: 7 }, (_, i) => dayBefore(6 - i));
    return achievements({
      totals: stats.totals,
      best: stats.streak.best,
      tasksDone: stats.done.length,
      languages: detailTotals(projects, week, 'languages').size,
      hours: detailTotals(projects, [...stats.totals.keys()], 'hours'),
      projectsInADay: mostProjectsInADay(projects),
      agentSessions: usage?.sessions ?? 0,
    });
  }, [projects, stats, usage]);
  const bars = useMemo(() => projectBars(projects, range), [projects, range]);
  const empty = stats.totals.size === 0;

  return (
    <div className="flex flex-col gap-7">
      <section>
        <SectionHead
          title="Coding activity"
          count={
            empty
              ? undefined
              : `${hoursLabel(bars.total)} ${range === 7 ? 'this week' : 'in 30 days'} · ${hoursLabel(bars.total / range)} a day`
          }
        >
          {!empty && (
            <Tabs
              label="Range"
              value={String(range)}
              onChange={(v) => setRange(v === '30' ? 30 : 7)}
              options={[
                { id: '7', label: '7 days' },
                { id: '30', label: '30 days' },
              ]}
            />
          )}
        </SectionHead>
        <div className={`${PLATE} px-[18px] pt-3.5 pb-3`}>
          {empty ? (
            <p className="py-3 text-center text-muted">
              Your stats start with your first minutes in a project: AVA counts the time it is in front and you are
              active, as WakaTime does.
            </p>
          ) : (
            <ProjectBars bars={bars} projects={projects} range={range} goal={goal} onOpen={onOpen} />
          )}
        </div>
      </section>

      <CompanionPanel />

      {!empty && (
        <>
          <div className="grid gap-5 @3xl:grid-cols-2">
            <Panel title="Languages" aside={`last ${range} days · editor`}>
              <LanguageBars projects={projects} range={range} />
            </Panel>
            <Panel title="Time of day" aside={`last ${range} days`}>
              <HourBars projects={projects} range={range} />
            </Panel>
          </div>
          <Panel title="Last 12 months" aside={<HeatLegend />}>
            <YearHeatmap totals={stats.totals} />
          </Panel>
        </>
      )}

      <div className="grid gap-5 @3xl:grid-cols-2">
        <Panel
          title="Agents"
          aside={usage && `${formatCost(usage.totals.cost)} · ${usage.sessions} sessions · 30 days`}
        >
          {usage ? (
            <UsageChart days={usage.days.slice(-14)} />
          ) : (
            <div className="h-60 animate-pulse rounded-control bg-hover/60" />
          )}
        </Panel>
        <Panel title="Tasks shipped" aside="moved to Done">
          <ShippedBars dates={stats.done} />
        </Panel>
      </div>

      <Panel title="Achievements" aside={`${badges.filter((b) => b.progress === 1).length} / ${badges.length} earned`}>
        <ul className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-4">
          {badges.map((badge) => (
            <Badge key={badge.id} badge={badge} />
          ))}
        </ul>
      </Panel>
    </div>
  );
}

/** A quieter widget: its head on the ground, its content on a plate. */
function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <SectionHead title={title}>{aside && <span className="num text-xs text-faint">{aside}</span>}</SectionHead>
      <div className={`${PLATE} p-4`}>{children}</div>
    </section>
  );
}

type DayRow = { day: string; total: number } & Record<string, number | string>;
type Bars = ReturnType<typeof projectBars>;

/** Time per day, stacked by project (the five with the most time, then Other). */
function projectBars(projects: Project[], range: number) {
  const days = daysByProject(projects, range);
  const sums = new Map<string, number>();
  for (const d of days) for (const [id, s] of Object.entries(d.byProject)) sums.set(id, (sums.get(id) ?? 0) + s);
  const ranked = projects.filter((p) => (sums.get(p.id) ?? 0) > 0);
  const top = [...ranked].sort((a, b) => (sums.get(b.id) ?? 0) - (sums.get(a.id) ?? 0)).slice(0, MOST_SERIES);
  // In the project list's order, each in its own colour: the colour that lights the window when it is open.
  const shown = projects.filter((p) => top.includes(p)).map((p) => ({ project: p, fill: projectColor(p) }));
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
  const keys = [
    ...shown.map((s) => ({ key: s.project.id, fill: s.fill })),
    ...(hasOther ? [{ key: 'other', fill: OTHER_FILL }] : []),
  ];
  const total = data.reduce((sum, d) => sum + d.total, 0);
  const best = data.reduce((a, b) => (b.total > a.total ? b : a), data[0] ?? { day: '', total: 0 });
  return { shown, hasOther, data, keys, sums, total, best };
}

/** The legend (each project's time, a link to it), then the bars, with the daily goal as a dashed line. */
function ProjectBars({
  bars,
  projects,
  range,
  goal,
  onOpen,
}: {
  bars: Bars;
  projects: Project[];
  range: number;
  goal: number;
  onOpen: (id: string) => void;
}) {
  const { shown, hasOther, data, keys, sums, best } = bars;
  const name = (key: string) => projects.find((p) => p.id === key)?.name ?? 'Other';

  return (
    <figure className="flex flex-col gap-2.5">
      <figcaption className="flex flex-wrap items-center gap-x-[18px] gap-y-1.5 text-xs text-muted">
        {shown.map(({ project, fill }) => (
          <button
            key={project.id}
            type="button"
            title={`Open ${project.name}`}
            onClick={() => onOpen(project.id)}
            className="flex items-center gap-1.5 rounded-chip transition-colors duration-[120ms] hover:text-foreground"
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
        <span
          className="ml-auto flex items-center gap-1.5 text-faint"
          title={
            best.total > 0 ? `Best day: ${longDay.format(asDate(best.day))}, ${hoursLabel(best.total)}` : undefined
          }
        >
          <span className="w-3 border-t border-dashed border-faint" />
          {hoursLabel(goal)} daily goal
        </span>
      </figcaption>
      <div className="h-52" role="img" aria-label="Time per day by project; the table below lists it">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
            barCategoryGap={range > 7 ? 3 : '34%'}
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
                strokeWidth={1.5}
                radius={3}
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
    <div className="glass relative flex min-w-44 flex-col gap-1.5 rounded-control px-3 py-2.5 text-xs glass-strong">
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
          <span className="h-1 overflow-hidden rounded-full bg-hover">
            <span
              className={`block h-full rounded-full ${i >= top.length ? 'bg-faint/60' : 'bg-foreground/45'}`}
              style={{ width: `${Math.max(2, (seconds / all) * 100)}%` }}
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
              axisLine={{ stroke: 'var(--color-border)' }}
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
                    <TipRow color="var(--color-muted)" label="Time" value={hoursLabel(row.hours * 3600)} />
                  </ChartTip>
                );
              }}
            />
            <Bar
              dataKey="hours"
              fill="var(--color-muted)"
              fillOpacity={0.7}
              radius={[3, 3, 0, 0]}
              animationDuration={600}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

const HEAT = ['bg-hover', 'bg-foreground/15', 'bg-foreground/30', 'bg-foreground/50', 'bg-foreground/75'];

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
          className="glass pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-control px-2.5 py-1.5 text-xs whitespace-nowrap glass-strong"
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
              axisLine={{ stroke: 'var(--color-border)' }}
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
                    <TipRow color="var(--color-muted)" label="Tasks done" value={String(row.tasks)} />
                  </ChartTip>
                );
              }}
            />
            <Bar
              dataKey="tasks"
              fill="var(--color-muted)"
              fillOpacity={0.7}
              radius={[4, 4, 0, 0]}
              animationDuration={600}
            />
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
    <li className="flex items-center gap-3 rounded-control bg-plate-2 px-3 py-2.5" title={badge.goal}>
      <span
        className={`grid size-9 shrink-0 place-items-center squircle ${earned ? 'bg-accent/15 text-accent-text' : 'bg-hover text-faint'}`}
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
