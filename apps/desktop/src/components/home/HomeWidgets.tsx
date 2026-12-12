import { ArrowDownRight, ArrowUpRight, Award, Check, Flame, PawPrint, Rocket } from 'lucide-react';
import { type ReactNode, useMemo, useRef, useState } from 'react';

import { AGENT_NAMES } from '@/lib/api';
import { setSetting } from '@/lib/appearance';
import { formatCost } from '@/lib/format';
import {
  AVA_COMPANION,
  companionMood,
  companionName,
  companionSlug,
  openCompanionSettings,
  useCompanion,
  useInstalledPets,
} from '@/lib/pets';
import { useSessionStates } from '@/lib/sessionActivity';
import {
  type Achievement,
  STREAK_MINIMUM,
  achievements,
  dayBefore,
  detailTotals,
  hoursLabel,
  mostProjectsInADay,
} from '@/lib/stats';
import { isStarted, shownServices } from '@/lib/tasks';
import { localDay } from '@/lib/timeTracking';
import { useMemberStates } from '@/lib/workforce';

import { AgentMark } from '../AgentMark';
import { AvaRig } from '../ava/AvaRig';
import { avaMood, Roamer } from '../ava/Roamer';
import { AgentTile, STATE_NAMES, greeting, summary } from '../HomeView';
import { PetSprite } from '../pets/PetSprite';
import { ROW } from '../Plates';
import type { BlockProps } from '../profile/ProfileBlocks';
import { Title } from '../profile/ProfileKit';
import { BADGE_ICONS, useMounted } from '../profile/ProfileWidgets';
import { ProjectLogo } from '../ProjectLogo';
import { Skeleton } from '../Skeleton';
import { Tabs } from '../Tabs';
import { Button } from '../ui';
import {
  HeatLegend,
  MiniBars,
  ProjectBars,
  Sparkline,
  YearHeatmap,
  asDate,
  longDay,
  monthDay,
  projectBars,
  shortDay,
  yearSums,
  yearWeeks,
} from './HomeCharts';
import { GOALS, GOAL_KEY, seriesOf, useGoal, useHome, useRoll, useTimeStats } from './homeData';

/** The widgets Home adds to the page's registry, and the game's widgets both grids share. */
export function HomeBlock(props: BlockProps) {
  switch (props.block.kind) {
    case 'streak':
      return <Streak {...props} />;
    case 'heatmap':
      return <Heatmap {...props} />;
    case 'badges':
      return <Badges {...props} />;
    case 'hours':
      return <Hours {...props} />;
    case 'shipped':
      return <Shipped {...props} />;
    case 'codeLanguages':
      return <CodeLanguages {...props} />;
    case 'greeting':
      return <Greeting {...props} />;
    case 'today':
      return <Today {...props} />;
    case 'activity':
      return <Activity {...props} />;
    case 'agents':
      return <Agents {...props} />;
    case 'needs':
      return <Needs {...props} />;
    case 'inflight':
      return <InFlight {...props} />;
    case 'usage':
      return <Usage {...props} />;
    case 'companion':
      return <Companion />;
    default:
      return null;
  }
}

/** A Home widget drawn where Home's live data is not: the gallery of another grid. */
function OnlyOnHome() {
  return <p className="grid h-full place-items-center text-xs text-muted">Shows on Home.</p>;
}

/** A figure that rolls up to its value: tabular, tight, 600. */
function Figure({
  value,
  format,
  className = '',
}: {
  value: number;
  format: (v: number) => string;
  className?: string;
}) {
  const shown = useRoll(value);
  return (
    <span className={`num leading-none font-semibold tracking-[-0.025em] ${className}`}>
      {format(value === 0 ? 0 : shown)}
    </span>
  );
}

const whole = (v: number) => Math.round(v).toLocaleString('en-US');

// The hero.

/**
 * The page's first words, on the ground rather than on a card: the greeting, the day in a sentence, and the one thing
 * that waits on you, to act on at once.
 */
function Greeting({ block, projects }: BlockProps) {
  const home = useHome();
  const first = home?.user?.trim().split(/\s+/)[0];
  const atWork = home?.atWork ?? [];
  const inProgress = projects.reduce(
    (sum, p) => sum + p.tasks.filter((t) => isStarted(t.status) && !t.archived).length,
    0,
  );
  const next = home?.needs[0];
  const slot = useRef<HTMLSpanElement>(null);
  return (
    <div className="relative flex h-full items-center gap-5 pr-4 pl-1">
      {/* AVA's place by the greeting: it can be picked up anywhere in the block and falls back onto this line. */}
      <span ref={slot} className="size-[76px] shrink-0" />
      <Roamer
        character={{ slug: AVA_COMPANION, name: 'AVA' }}
        mood="idle"
        size={76}
        avaScale={1}
        stageClassName="absolute inset-0 z-10"
        ground={(stage) => groundOf(slot.current, stage)}
        start={(stage) => leftOf(slot.current, stage)}
        storeKey="ava.home.spot"
        label="AVA"
      />
      <div className="flex min-w-0 flex-col justify-center gap-2.5">
        <h1 className="text-[32px] leading-[1.1] font-semibold tracking-[-0.03em] text-balance">
          {block.title ?? greeting()}
          {first && !block.title ? `, ${first}` : ''}
        </h1>
        <p className="text-read text-pretty text-muted">{summary(atWork, inProgress, projects.length)}</p>
        {next ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="text-xs text-faint">Up next</span>
            <button
              type="button"
              onClick={next.run}
              className="flex h-8 min-w-0 press items-center gap-2 rounded-control bg-panel py-1 pr-1 pl-2 text-left shadow-[inset_0_0_0_1px_var(--color-border)] transition-[box-shadow] duration-[120ms] hover:shadow-[inset_0_0_0_1px_var(--color-border-strong)]"
            >
              <span className="grid size-5 shrink-0 place-items-center text-muted [&>*]:scale-[0.62]">{next.lead}</span>
              <span className="min-w-0 truncate font-medium">{next.title}</span>
              <span className="shrink-0 rounded-chip bg-accent px-2 py-0.5 text-xs font-medium text-on-accent">
                {next.action}
              </span>
            </button>
          </div>
        ) : (
          home && (
            <span className="flex items-center gap-1.5 text-xs text-muted">
              <Check className="size-3.5 text-success" /> Nothing waits for you.
            </span>
          )
        )}
      </div>
    </div>
  );
}

/** The bottom of AVA's place by the greeting, in its stage. */
function groundOf(slot: HTMLElement | null, stage: HTMLElement): number {
  if (!slot) return stage.clientHeight;
  return slot.getBoundingClientRect().bottom - stage.getBoundingClientRect().top;
}

/** The left of AVA's place by the greeting, in its stage. */
function leftOf(slot: HTMLElement | null, stage: HTMLElement): number {
  if (!slot) return 0;
  return slot.getBoundingClientRect().left - stage.getBoundingClientRect().left;
}

// Today against the goal.

/** A ring that closes as the day fills; the goal's hours are notches on its track, the head a knob. */
function GoalRing({ share, hours, children }: { share: number; hours: number; children?: ReactNode }) {
  const ready = useMounted();
  const r = 42;
  const length = 2 * Math.PI * r;
  const pct = ready ? Math.min(1, Math.max(0.015, share)) : 0;
  const notches = hours <= 8 ? Array.from({ length: hours }, (_, i) => (i / hours) * 360) : [];
  return (
    <div className="relative grid aspect-square h-full max-h-full min-h-0 place-items-center">
      <svg viewBox="0 0 100 100" className="absolute inset-0 size-full -rotate-90 overflow-visible" aria-hidden="true">
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--color-hover)" strokeWidth={9} />
        {notches.map((deg) => (
          <circle
            key={deg}
            cx={50 + r * Math.cos((deg * Math.PI) / 180)}
            cy={50 + r * Math.sin((deg * Math.PI) / 180)}
            r={1.1}
            fill="var(--color-faint)"
            opacity={0.6}
          />
        ))}
        <circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          stroke={share >= 1 ? 'var(--color-success)' : 'var(--color-accent)'}
          strokeWidth={9}
          strokeLinecap="round"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - pct)}
          style={{ transition: 'stroke-dashoffset 1100ms var(--ease-out-soft), stroke 300ms' }}
        />
        <g
          style={{
            transform: `rotate(${pct * 360}deg)`,
            transformOrigin: '50px 50px',
            transition: 'transform 1100ms var(--ease-out-soft)',
          }}
        >
          <circle cx={50 + r} cy="50" r={3} fill="var(--color-panel)" />
        </g>
      </svg>
      <div className="relative flex flex-col items-center">{children}</div>
    </div>
  );
}

function GoalPicker({ goal }: { goal: number }) {
  return (
    <select
      aria-label="Daily goal"
      data-no-drag
      value={goal / 60}
      onChange={(e) => void setSetting(GOAL_KEY, Number(e.target.value))}
      className="-mx-0.5 cursor-pointer appearance-none rounded-chip bg-transparent px-0.5 text-muted underline decoration-dotted underline-offset-2 outline-none hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
    >
      {GOALS.map((g) => (
        <option key={g} value={g}>
          {hoursLabel(g * 60)}
        </option>
      ))}
    </select>
  );
}

function Change({ week, previous }: { week: number; previous: number }) {
  if (previous <= 0) return <span className="text-faint">nothing the week before</span>;
  const change = Math.round(((week - previous) / previous) * 100);
  return (
    <span className={`flex items-center gap-0.5 ${change >= 0 ? 'text-success' : 'text-muted'}`}>
      {change >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
      <span className="num">{Math.abs(change)}%</span>
    </span>
  );
}

function Today({ block, projects }: BlockProps) {
  const goal = useGoal();
  const stats = useTimeStats(projects);
  const today = stats.totals.get(localDay()) ?? 0;
  const left = goal - today;
  const { week, previous } = stats.wow;
  const best = [...stats.totals.entries()].reduce<[string, number]>((a, b) => (b[1] > a[1] ? b : a), ['', 0]);
  const centre = (
    <>
      <Figure value={today} format={hoursLabel} className={block.w === 1 ? 'text-[20px]' : 'text-[30px]'} />
      <span className="mt-1.5 flex items-center gap-1 text-xs text-faint">
        of <GoalPicker goal={goal} />
      </span>
    </>
  );
  const verdict =
    left <= 0 ? (
      <span className="flex items-center gap-1 text-success">
        <Check className="size-3.5" /> Goal reached
      </span>
    ) : (
      <span className="text-muted">
        <span className="num font-medium text-foreground">{hoursLabel(left)}</span> to go
      </span>
    );

  if (block.w === 1) return <GoalRing share={today / goal} hours={goal / 3600} children={centre} />;
  if (block.h === 1)
    return (
      <div className="flex h-full items-center gap-4">
        <GoalRing share={today / goal} hours={goal / 3600} children={centre} />
        <div className="flex min-w-0 flex-col gap-1 text-xs">
          <Title>{block.title ?? 'Today'}</Title>
          {verdict}
          <span className="flex items-center gap-1 text-muted">
            <span className="num">{hoursLabel(week)}</span> this week <Change week={week} previous={previous} />
          </span>
        </div>
      </div>
    );
  return (
    <div className="flex h-full flex-col gap-3">
      <Title aside={verdict}>{block.title ?? 'Today'}</Title>
      <div className="flex min-h-0 flex-1 justify-center py-1">
        <GoalRing share={today / goal} hours={goal / 3600} children={centre} />
      </div>
      <div className="grid grid-cols-2 gap-3 border-t border-border pt-3 text-xs">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-muted">This week</span>
          <span className="flex items-center gap-1.5">
            <span className="num text-[15px] font-semibold">{hoursLabel(week)}</span>
            <Change week={week} previous={previous} />
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5" title={best[0] ? longDay.format(asDate(best[0])) : undefined}>
          <span className="text-muted">Best day</span>
          <span className="flex items-baseline gap-1.5">
            <span className="num text-[15px] font-semibold">{hoursLabel(best[1])}</span>
            {best[0] && <span className="truncate text-faint">{monthDay.format(asDate(best[0]))}</span>}
          </span>
        </div>
      </div>
    </div>
  );
}

// Streak.

function Streak({ block, projects }: BlockProps) {
  const { totals, streak } = useTimeStats(projects);
  const { current, best, todayCounts } = streak;
  const week = Array.from({ length: 7 }, (_, i) => dayBefore(6 - i));
  const lit = current > 0;
  let note = `Best ${best} ${best === 1 ? 'day' : 'days'}`;
  if (current === 0) note = `${hoursLabel(STREAK_MINIMUM)} today starts one`;
  else if (!todayCounts) note = `${hoursLabel(STREAK_MINIMUM)} today keeps it`;
  else if (current >= best) note = 'Your best so far';
  const dots = (
    <span className="flex items-center gap-1" aria-label="The last seven days">
      {week.map((day) => {
        const counted = (totals.get(day) ?? 0) >= STREAK_MINIMUM;
        const isToday = day === localDay();
        return (
          <span
            key={day}
            title={`${shortDay.format(asDate(day))}: ${hoursLabel(totals.get(day) ?? 0)}`}
            className={`h-1.5 flex-1 rounded-full ${counted ? 'bg-warning' : 'bg-hover'} ${
              isToday && !counted ? 'shadow-[inset_0_0_0_1px_var(--color-warning)]' : ''
            }`}
          />
        );
      })}
    </span>
  );
  const figure = (
    <span className="flex items-baseline gap-1.5">
      <Figure value={current} format={whole} className="text-[30px]" />
      <span className="text-xs text-muted">{current === 1 ? 'day' : 'days'}</span>
    </span>
  );
  if (block.w === 1)
    return (
      <div className="flex h-full flex-col gap-2">
        <Title>
          <span className="flex items-center gap-1.5">
            <Flame className={`size-3.5 ${lit ? 'text-warning' : ''}`} fill={lit ? 'currentColor' : 'none'} />
            {block.title ?? 'Streak'}
          </span>
        </Title>
        {figure}
        <span className="mt-auto truncate text-[11px] text-faint">{note}</span>
        {dots}
      </div>
    );
  return (
    <div className="flex h-full items-center gap-5">
      <span
        className={`grid size-14 shrink-0 place-items-center squircle ${
          lit ? 'bg-warning/15 text-warning' : 'bg-hover text-faint'
        }`}
      >
        <Flame className="size-7" fill={lit ? 'currentColor' : 'none'} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Title>{block.title ?? 'Streak'}</Title>
        {figure}
        {dots}
        <span className="truncate text-xs text-faint">{note}</span>
      </div>
    </div>
  );
}

// Tasks shipped.

function Shipped({ block, projects }: BlockProps) {
  const { done } = useTimeStats(projects);
  const span = block.w > 1 ? 14 : 7;
  const days = Array.from({ length: span }, (_, i) => dayBefore(span - 1 - i));
  const counts = new Map<string, number>();
  for (const at of done) {
    const day = localDay(new Date(at));
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const values = days.map((d) => counts.get(d) ?? 0);
  const week = values.slice(-7).reduce((a, b) => a + b, 0);
  return (
    <div className="flex h-full flex-col gap-2">
      <Title aside={block.w > 1 ? `${done.length} in all` : undefined}>
        <span className="flex items-center gap-1.5">
          <Rocket className="size-3.5" /> {block.title ?? 'Shipped'}
        </span>
      </Title>
      <span className="flex items-baseline gap-1.5">
        <Figure value={week} format={whole} className="text-[30px]" />
        <span className="text-xs text-muted">{week === 1 ? 'task' : 'tasks'} this week</span>
      </span>
      <MiniBars
        values={values}
        labels={days.map((d) => monthDay.format(asDate(d)))}
        highlight={values.length - 1}
        format={(v) => `${v} ${v === 1 ? 'task' : 'tasks'}`}
        className="mt-auto min-h-0 flex-1"
      />
    </div>
  );
}

// Coding activity.

function Activity({ block, projects }: BlockProps) {
  const home = useHome();
  const goal = useGoal();
  const [range, setRange] = useState<7 | 30>(7);
  const bars = useMemo(() => projectBars(projects, range), [projects, range]);
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-col">
          <Title>{block.title ?? 'Coding activity'}</Title>
          <span className="mt-1 flex items-baseline gap-2">
            <Figure value={bars.total} format={hoursLabel} className="text-[22px]" />
            <span className="num truncate text-xs text-muted">
              {range === 7 ? 'this week' : 'in 30 days'} · {hoursLabel(bars.total / range)} a day
            </span>
          </span>
        </div>
        <div data-no-drag className="ml-auto">
          <Tabs
            label="Range"
            value={String(range)}
            onChange={(v) => setRange(v === '30' ? 30 : 7)}
            options={[
              { id: '7', label: '7 days' },
              { id: '30', label: '30 days' },
            ]}
          />
        </div>
      </div>
      {bars.total === 0 ? (
        <p className="my-auto text-center text-muted">
          Your stats start with your first minutes in a project: AVA counts the time it is in front and you are active.
        </p>
      ) : (
        <ProjectBars
          bars={bars}
          projects={projects}
          range={range}
          goal={goal}
          onOpen={home ? (id) => home.onOpen(id, 'overview') : undefined}
        />
      )}
    </div>
  );
}

// Agents at work.

function Agents({ block, editing }: BlockProps) {
  const home = useHome();
  if (!home) return <OnlyOnHome />;
  const { atWork } = home;
  const head = (
    <div className="flex items-baseline gap-2 px-4 pt-3.5 pb-1">
      <Title aside={atWork && atWork.length > 0 ? atWork.length : undefined}>{block.title ?? 'Agents at work'}</Title>
    </div>
  );
  if (atWork === null)
    return (
      <div className="flex h-full flex-col">
        {head}
        <div className="flex flex-1 gap-3 px-4 pb-4">
          <Skeleton className="h-full flex-1" />
          <Skeleton className="h-full flex-1" />
        </div>
      </div>
    );
  if (atWork.length === 0)
    return (
      <div className="flex h-full flex-col">
        {head}
        <div className="flex flex-1 items-center gap-3 px-4 pb-3">
          <AgentMark kind={null} size={36} title="No agent running" />
          <p className="text-muted">
            No agent is running. Start one from a project’s sessions: each works on its own branch.
          </p>
        </div>
      </div>
    );
  // As many tiles as fit at a readable width, on the tile's rows; the count in the title says how many run.
  return (
    <div className="flex h-full flex-col">
      {head}
      <div
        className="grid min-h-0 flex-1 overflow-hidden"
        style={{
          gridTemplateColumns: 'repeat(auto-fit, minmax(232px, 1fr))',
          gridTemplateRows: `repeat(${block.h > 1 ? 2 : 1}, minmax(0, 1fr))`,
          gridAutoRows: 0,
        }}
      >
        {atWork.map((work) => (
          <AgentTile
            key={work.agent.pid}
            work={work}
            onOpen={work.project && !editing ? () => home.onOpen(work.project?.id ?? '', 'code') : undefined}
          />
        ))}
      </div>
    </div>
  );
}

// Needs you.

function Needs({ block, editing }: BlockProps) {
  const home = useHome();
  if (!home) return <OnlyOnHome />;
  const { needs } = home;
  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pt-3.5 pb-1.5">
        <Title aside={needs.length || undefined}>{block.title ?? 'Needs you'}</Title>
      </div>
      {needs.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 pb-4 text-center">
          <span className="grid size-10 place-items-center bg-success/12 squircle text-success">
            <Check className="size-5" />
          </span>
          <p className="text-muted">Nothing waits for you: no agent asks, no review, nothing late.</p>
        </div>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto [&>*+*]:shadow-[0_-1px_0_var(--color-border)]">
          {needs.map((need) => (
            <li key={need.key} className={`${ROW} hover:bg-hover`}>
              <span className="grid size-[30px] shrink-0 place-items-center text-muted">{need.lead}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{need.title}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                  <ProjectLogo project={need.project} className="size-3.5 text-[8px]" />
                  <span className="min-w-0 truncate">{need.meta}</span>
                </span>
              </span>
              <Button className="h-6 px-2 text-xs" disabled={editing} onClick={need.run}>
                {need.action}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Projects in flight.

function InFlight({ block, projects, editing }: BlockProps) {
  const home = useHome();
  const days = Array.from({ length: 14 }, (_, i) => dayBefore(13 - i));
  const rows = projects.map((project) => {
    const series = days.map((d) => project.time?.[d] ?? 0);
    return {
      project,
      series,
      week: series.slice(-7).reduce((a, b) => a + b, 0),
      open: project.tasks.filter((t) => t.status !== 'done' && t.parentId === null && !t.archived).length,
      started: project.tasks.filter((t) => isStarted(t.status) && !t.archived).length,
      services: shownServices(project.services).length,
      crew: (home?.atWork ?? []).filter((w) => w.project?.id === project.id),
    };
  });
  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pt-3.5 pb-1.5">
        <Title aside="last 14 days">{block.title ?? 'Projects in flight'}</Title>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto [&>*+*]:shadow-[0_-1px_0_var(--color-border)]">
        {rows.map((row) => (
          <li key={row.project.id}>
            <button
              type="button"
              disabled={!home || editing}
              onClick={() => home?.onOpen(row.project.id, 'overview')}
              className={`${ROW} enabled:hover:bg-hover`}
            >
              <ProjectLogo
                project={row.project}
                loading={home?.loadingIcons.has(row.project.id)}
                className="size-7 bg-active text-xs"
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{row.project.name}</span>
                <span className="truncate text-xs text-muted">
                  {[
                    `${row.open} open`,
                    row.started > 0 ? `${row.started} in progress` : '',
                    block.w > 3 ? `${row.services} ${row.services === 1 ? 'service' : 'services'}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              {row.crew.length > 0 && (
                <span className="flex shrink-0 -space-x-1">
                  {row.crew.slice(0, 2).map((w) => (
                    <AgentMark
                      key={w.agent.pid}
                      kind={w.agent.kind}
                      bot={w.bot}
                      state={w.state}
                      size={18}
                      title={`${w.session?.name ?? w.bot?.name ?? AGENT_NAMES[w.agent.kind]}, ${STATE_NAMES[w.state]}`}
                    />
                  ))}
                </span>
              )}
              <Sparkline values={row.series} color={seriesOf(projects, row.project.id)} />
              <span className="num w-12 shrink-0 text-right text-xs text-muted" title="This week">
                {row.week > 0 ? hoursLabel(row.week) : '—'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// The agents' usage.

const AGENTS = [
  { key: 'claude', kind: 'claude', label: 'Claude Code', fill: 'var(--color-series-claude)' },
  { key: 'codex', kind: 'codex', label: 'Codex', fill: 'var(--color-series-codex)' },
] as const;

function Usage({ block }: BlockProps) {
  const home = useHome();
  const ready = useMounted();
  if (!home) return <OnlyOnHome />;
  const { usage } = home;
  if (!usage)
    return (
      <div className="flex h-full flex-col gap-3">
        <Title>{block.title ?? 'Agents’ usage'}</Title>
        <Skeleton className="h-8 w-32" />
        <Skeleton className="w-full flex-1" />
      </div>
    );
  const sums = AGENTS.map((a) => ({ ...a, cost: usage.days.reduce((s, d) => s + d[a.key], 0) }));
  const total = sums.reduce((s, a) => s + a.cost, 0);
  const recent = usage.days.slice(-14);
  const most = Math.max(...recent.map((d) => d.claude + d.codex), 0) || 1;
  return (
    <div className="flex h-full flex-col gap-3">
      <Title aside={`${usage.sessions} sessions · 30 days`}>{block.title ?? 'Agents’ usage'}</Title>
      <div className="flex flex-col gap-1">
        <Figure value={total} format={(v) => formatCost(v)} className="text-[28px]" />
        <span className="text-xs text-muted">what the API would have charged</span>
      </div>
      <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" role="img" aria-label="Share of the cost by agent">
        {sums.map((a) => (
          <span
            key={a.key}
            className="h-full rounded-full transition-[flex-grow] duration-700 ease-[var(--ease-out-soft)]"
            style={{ flexGrow: ready ? Math.max(a.cost, total * 0.02) : 1, background: a.fill }}
          />
        ))}
      </div>
      <ul className="flex flex-col gap-1.5">
        {sums.map((a) => (
          <li key={a.key} className="flex items-center gap-2 text-[13px]">
            <AgentMark kind={a.kind} size={18} title={a.label} />
            <span className="truncate">{a.label}</span>
            <span className="num ml-auto text-xs text-muted">
              {total > 0 ? Math.round((a.cost / total) * 100) : 0}%
            </span>
            <span className="num w-16 text-right font-medium">{formatCost(a.cost)}</span>
          </li>
        ))}
      </ul>
      {block.h > 1 && (
        <div
          className="mt-auto flex min-h-0 flex-1 items-end gap-[3px] border-t border-border pt-3"
          role="img"
          aria-label="Cost per day over two weeks, Claude Code and Codex stacked"
        >
          {recent.map((d) => {
            const sum = d.claude + d.codex;
            return (
              <span
                key={d.date}
                title={`${longDay.format(asDate(d.date))}: Claude Code ${formatCost(d.claude)}, Codex ${formatCost(d.codex)}`}
                className="flex min-w-0 flex-1 flex-col-reverse gap-[2px] transition-[height] duration-700 ease-[var(--ease-out-soft)]"
                style={{ height: ready ? `${Math.max(4, (sum / most) * 100)}%` : '4%' }}
              >
                {AGENTS.map((a) =>
                  d[a.key] > 0 ? (
                    <span
                      key={a.key}
                      className="min-h-[2px] rounded-[3px]"
                      style={{ flexGrow: d[a.key], background: a.fill }}
                    />
                  ) : null,
                )}
                {sum === 0 && <span className="h-full rounded-[3px] bg-hover" />}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Your year.

function Heatmap({ block, projects }: BlockProps) {
  const { totals } = useTimeStats(projects);
  const weeks = useMemo(() => yearWeeks(), []);
  const [hovered, setHovered] = useState<string | null>(null);
  const year = yearSums(totals, weeks);
  return (
    <div className="flex h-full flex-col gap-2">
      <Title
        aside={
          hovered ? (
            <span className="text-muted">
              <span className="font-medium text-foreground">{hoursLabel(totals.get(hovered) ?? 0)}</span> ·{' '}
              {longDay.format(asDate(hovered))}
            </span>
          ) : (
            <HeatLegend />
          )
        }
      >
        {block.title ?? (
          <>
            <span className="text-foreground">{hoursLabel(year.hours)}</span> in 12 months ·{' '}
            <span className="text-foreground">{year.active}</span> active days
          </>
        )}
      </Title>
      <YearHeatmap totals={totals} weeks={weeks} onHover={setHovered} />
    </div>
  );
}

// Time of day.

function Hours({ block, projects }: BlockProps) {
  const days = Array.from({ length: 30 }, (_, i) => dayBefore(i));
  const totals = detailTotals(projects, days, 'hours');
  const values = Array.from({ length: 24 }, (_, h) => totals.get(String(h)) ?? 0);
  const peak = values.reduce((best, v, h) => (v > (values[best] ?? 0) ? h : best), 0);
  const label = (h: number) => `${String(h).padStart(2, '0')}:00`;
  let when = 'a night owl';
  if (peak >= 5 && peak < 12) when = 'a morning person';
  else if (peak >= 12 && peak < 18) when = 'an afternoon person';
  else if (peak >= 18 && peak < 23) when = 'an evening person';
  if ((values[peak] ?? 0) === 0)
    return (
      <div className="flex h-full flex-col gap-2">
        <Title>{block.title ?? 'Time of day'}</Title>
        <p className="my-auto text-xs text-muted">The hours fill in as you work: AVA notes when your time happens.</p>
      </div>
    );
  return (
    <div className="flex h-full flex-col gap-2">
      <Title aside="30 days">{block.title ?? 'Time of day'}</Title>
      <span className="text-xs text-muted">
        Most active around <span className="num font-medium text-foreground">{label(peak)}</span> · {when}
      </span>
      <MiniBars
        values={values}
        labels={values.map((_, h) => `${label(h)} – ${label((h + 1) % 24)}`)}
        highlight={peak}
        format={(v) => hoursLabel(v)}
        className="min-h-0 flex-1"
      />
      <span className="-mt-1 flex justify-between text-[10px] text-faint tabular-nums">
        {[0, 6, 12, 18, 23].map((h) => (
          <span key={h}>{label(h)}</span>
        ))}
      </span>
    </div>
  );
}

// Achievements.

function Medal({ badge }: { badge: Achievement }) {
  const Icon = BADGE_ICONS[badge.id] ?? Award;
  const earned = badge.progress >= 1;
  const ready = useMounted();
  const r = 21;
  const length = 2 * Math.PI * r;
  return (
    <li
      title={`${badge.name}: ${badge.goal}${earned ? '' : ` (${badge.detail})`}`}
      className="flex min-h-0 min-w-0 flex-col items-center gap-1.5 overflow-hidden"
    >
      <span className="relative grid size-12 shrink-0 place-items-center">
        {!earned && (
          <svg viewBox="0 0 48 48" className="absolute inset-0 size-full -rotate-90" aria-hidden="true">
            <circle cx="24" cy="24" r={r} fill="none" stroke="var(--color-hover)" strokeWidth={2.5} />
            <circle
              cx="24"
              cy="24"
              r={r}
              fill="none"
              stroke="var(--color-accent)"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeDasharray={length}
              strokeDashoffset={length * (1 - (ready ? Math.max(0.02, badge.progress) : 0))}
              style={{ transition: 'stroke-dashoffset 1000ms var(--ease-out-soft)' }}
            />
          </svg>
        )}
        <span
          className={`relative grid place-items-center squircle ${
            earned
              ? 'size-11 bg-accent/15 text-accent-text shadow-[inset_0_0_0_1px_color-mix(in_oklch,var(--color-accent)_35%,transparent)]'
              : 'size-9 bg-hover text-faint'
          }`}
        >
          <Icon className={earned ? 'size-5' : 'size-4'} />
        </span>
      </span>
      <span className={`max-w-full truncate text-[11px] ${earned ? 'font-medium' : 'text-muted'}`}>{badge.name}</span>
    </li>
  );
}

function Badges({ block, projects }: BlockProps) {
  const home = useHome();
  const { totals, streak, done } = useTimeStats(projects);
  const badges = useMemo(() => {
    const week = Array.from({ length: 7 }, (_, i) => dayBefore(6 - i));
    return achievements({
      totals,
      best: streak.best,
      tasksDone: done.length,
      languages: detailTotals(projects, week, 'languages').size,
      hours: detailTotals(projects, [...totals.keys()], 'hours'),
      projectsInADay: mostProjectsInADay(projects),
      agentSessions: home?.usage?.sessions ?? 0,
    });
  }, [projects, totals, streak.best, done.length, home?.usage?.sessions]);
  const earned = badges.filter((b) => b.progress >= 1).length;
  return (
    <div className="flex h-full flex-col gap-3">
      <Title aside={`${earned} / ${badges.length} earned`}>{block.title ?? 'Achievements'}</Title>
      {/* As many as fit on the tile's rows; the rest wait for a wider tile. */}
      <ul
        className="grid min-h-0 flex-1 grid-cols-[repeat(auto-fill,minmax(68px,1fr))] content-center gap-x-2 gap-y-3 overflow-hidden"
        style={{ gridTemplateRows: `repeat(${block.h > 1 ? 3 : 1}, auto)`, gridAutoRows: 0 }}
      >
        {badges.map((b) => (
          <Medal key={b.id} badge={b} />
        ))}
      </ul>
    </div>
  );
}

// Languages you edit.

function CodeLanguages({ block, projects }: BlockProps) {
  const ready = useMounted();
  const totals = detailTotals(
    projects,
    Array.from({ length: 7 }, (_, i) => dayBefore(i)),
    'languages',
  );
  const sorted = [...totals].sort((a, b) => b[1] - a[1]);
  const all = sorted.reduce((sum, [, s]) => sum + s, 0);
  const rows = sorted.slice(0, block.h > 1 ? 8 : 3);
  return (
    <div className="flex h-full flex-col gap-2.5">
      <Title aside="this week">{block.title ?? 'Languages you edit'}</Title>
      {all === 0 ? (
        <p className="my-auto text-xs text-muted">Open files in the Code tab: the time goes to their language.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map(([name, seconds]) => (
            <li key={name} className="grid grid-cols-[minmax(0,6rem)_1fr_2.5rem] items-center gap-3 text-[13px]">
              <span className="truncate">{name}</span>
              <span className="h-1.5 overflow-hidden rounded-full bg-hover">
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-700 ease-[var(--ease-out-soft)]"
                  style={{ width: ready ? `${Math.max(3, (seconds / all) * 100)}%` : '0%' }}
                />
              </span>
              <span className="num text-right text-xs text-muted" title={hoursLabel(seconds)}>
                {Math.round((seconds / all) * 100)}%
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// The companion.

function Companion() {
  const companion = useCompanion();
  const { pets } = useInstalledPets();
  const members = useMemberStates();
  const sessions = useSessionStates();
  const slug = companion ? companionSlug(companion) : null;
  const stats = useMemo(() => {
    const time = companion?.time ?? {};
    const of = (day: string) => (slug ? (time[day]?.[slug] ?? 0) : 0);
    const days = Array.from({ length: 7 }, (_, i) => dayBefore(6 - i));
    const sum = (from: number) =>
      Array.from({ length: 7 }, (_, i) => of(dayBefore(from + i))).reduce((a, b) => a + b, 0);
    return { days, values: days.map(of), today: of(localDay()), week: sum(0), previous: sum(7) };
  }, [companion, slug]);

  if (!slug)
    return (
      <button
        type="button"
        onClick={openCompanionSettings}
        className="flex h-full w-full flex-col items-start justify-between text-left"
      >
        <span className="grid size-10 place-items-center bg-hover squircle text-muted">
          <PawPrint className="size-5" />
        </span>
        <span className="flex flex-col gap-0.5">
          <span className="font-medium">A companion</span>
          <span className="text-xs text-muted">Pick a pet in Settings › Companion: it keeps you company here.</span>
        </span>
      </button>
    );
  const name = companionName(pets, slug);
  const mood = companionMood(members, sessions);
  return (
    <div className="flex h-full items-center gap-4">
      {slug === AVA_COMPANION ? (
        <span data-no-drag className="grid size-[92px] shrink-0 place-items-center">
          <AvaRig size={80} mood={avaMood(mood)} label="AVA, your companion" />
        </span>
      ) : (
        <PetSprite slug={slug} name={name} size={92} anim={mood} />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Title>
          <button type="button" data-no-drag onClick={openCompanionSettings} className="hover:text-foreground">
            {name}
          </button>
        </Title>
        <span className="flex items-baseline gap-1.5">
          <Figure value={stats.today} format={hoursLabel} className="text-[22px]" />
          <span className="text-xs text-muted">together today</span>
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted">
          <span className="num">{hoursLabel(stats.week)}</span> this week
          <Change week={stats.week} previous={stats.previous} />
        </span>
        <MiniBars
          values={stats.values}
          labels={stats.days.map((d) => shortDay.format(asDate(d)))}
          highlight={stats.values.length - 1}
          format={hoursLabel}
          className="h-5 max-w-44"
        />
      </div>
    </div>
  );
}
