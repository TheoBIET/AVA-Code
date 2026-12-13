import {
  CaretLeftIcon,
  CaretRightIcon,
  ClockIcon,
  FactoryIcon,
  FlameIcon,
  GitForkIcon,
  LightningIcon,
  MedalMilitaryIcon,
  MoonIcon,
  QuotesIcon,
  RobotIcon,
  RocketIcon,
  ShuffleIcon,
  StarIcon,
  SunHorizonIcon,
  TimerIcon,
  TranslateIcon,
} from '@getnothing/icons';
import { useEffect, useMemo, useRef, useState } from 'react';

import { type GitHubRepoCard, type Project, type Task } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { formatCount } from '@/lib/format';
import type { IconComponent } from '@/lib/icons';
import { type Achievement, STREAK_MINIMUM, gameOf, hoursLabel } from '@/lib/stats';
import { STATUSES, isStarted } from '@/lib/tasks';
import { localDay } from '@/lib/timeTracking';

import { MarkdownEditor } from '../MarkdownEditor';
import { ProjectLogo } from '../ProjectLogo';
import type { BlockProps } from './ProfileBlocks';
import { Markdown, Title, useOpen } from './ProfileKit';

export function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** True one frame after mount, so a ring or a bar can grow from nothing. */
export function useMounted() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return ready;
}

/** A progress ring drawn with a stroke; `r` and `width` are in a 100 by 100 box. */
export function Arc({ r, width, pct, color }: { r: number; width: number; pct: number; color: string }) {
  const ready = useMounted();
  const length = 2 * Math.PI * r;
  return (
    <g transform="rotate(-90 50 50)" fill="none" strokeWidth={width} strokeLinecap="round">
      <circle cx="50" cy="50" r={r} stroke="var(--color-border)" />
      <circle
        cx="50"
        cy="50"
        r={r}
        stroke={color}
        strokeDasharray={length}
        strokeDashoffset={length * (1 - (ready ? Math.max(0.02, Math.min(1, pct)) : 0))}
        style={{ transition: 'stroke-dashoffset 900ms var(--ease-out-soft)' }}
      />
    </g>
  );
}

/** Something to show when AVA has not counted a minute yet. */
function usePage(projects: Project[]) {
  return useMemo(() => gameOf(projects), [projects]);
}

// Level: experience, streak and badges.

export const BADGE_ICONS: Record<string, IconComponent> = {
  'first-hour': ClockIcon,
  marathon: TimerIcon,
  'week-streak': FlameIcon,
  'month-streak': LightningIcon,
  century: MedalMilitaryIcon,
  shipper: RocketIcon,
  factory: FactoryIcon,
  polyglot: TranslateIcon,
  'night-owl': MoonIcon,
  'early-bird': SunHorizonIcon,
  juggler: ShuffleIcon,
  conductor: RobotIcon,
};

function LevelRing({ pct, level, size }: { pct: number; level: number; size: number }) {
  return (
    <span className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" className="absolute inset-0 size-full" aria-hidden="true">
        <Arc r={44} width={7} pct={pct} color="var(--color-accent)" />
      </svg>
      <span className="flex flex-col items-center leading-none">
        <span className="text-[9px] font-medium tracking-[0.08em] text-faint uppercase">Lvl</span>
        <span
          className="mt-0.5 font-semibold tracking-[-0.02em] tabular-nums"
          style={{ fontSize: Math.round(size * 0.34) }}
        >
          {level}
        </span>
      </span>
    </span>
  );
}

function BadgeChip({ badge }: { badge: Achievement }) {
  const Icon = BADGE_ICONS[badge.id] ?? MedalMilitaryIcon;
  const earned = badge.progress >= 1;
  return (
    <span
      title={`${badge.name}: ${earned ? badge.goal : `${badge.goal} (${badge.detail})`}`}
      className="flex min-w-0 flex-col items-center gap-1"
    >
      <span
        className={`grid size-9 place-items-center squircle ${
          earned ? 'bg-accent/15 text-accent' : 'border border-border text-faint'
        }`}
      >
        <Icon className="size-4" />
      </span>
      <span className={`max-w-full truncate text-[10px] ${earned ? 'text-foreground' : 'text-muted'}`}>
        {badge.name}
      </span>
    </span>
  );
}

function StreakLine({ current, counts }: { current: number; counts: boolean }) {
  let tone = 'text-faint';
  if (current > 0) tone = counts ? 'text-warning' : 'text-muted';
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted tabular-nums">
      <FlameIcon className={`size-3.5 ${tone}`} />
      <span>
        <b className="font-semibold text-foreground">{current}</b> day{current === 1 ? '' : 's'}
      </span>
    </span>
  );
}

/** The badge closest to being earned: the next reward. */
function NextReward({ badge }: { badge: Achievement | undefined }) {
  if (!badge) return null;
  const Icon = BADGE_ICONS[badge.id] ?? MedalMilitaryIcon;
  return (
    <span title={badge.goal} className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
      <Icon className="size-3.5 shrink-0 text-accent-text" />
      <span className="shrink-0 text-faint">Next</span>
      <span className="truncate font-medium text-foreground">{badge.name}</span>
      <span className="ml-auto shrink-0 tabular-nums">{badge.detail}</span>
    </span>
  );
}

/** Level, experience, the next badge to earn and the streak, as a card: grows from a ring to a ring with its badges. */
export function Level({ block, projects }: BlockProps) {
  const { level, streak, badges } = usePage(projects);
  const pct = level.into / level.span;
  const togo = (level.span - level.into).toLocaleString('en-US');
  const { w, h } = block;
  const earned = badges.filter((b) => b.progress >= 1).length;
  const next = badges.find((b) => b.progress < 1);

  if (w === 1 && h === 1)
    return (
      <div className="flex h-full flex-col items-center justify-between">
        <LevelRing pct={pct} level={level.level} size={76} />
        <div className="flex w-full items-center justify-between gap-1">
          <span className="truncate text-xs font-medium">{level.title}</span>
          <StreakLine current={streak.current} counts={streak.todayCounts} />
        </div>
      </div>
    );

  const summary = (
    <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
      <div className="flex min-w-0 flex-col">
        <Title aside={`${earned}/${badges.length} badges`}>{block.title ?? 'Level'}</Title>
        <span className="mt-1 flex min-w-0 items-baseline gap-1.5">
          <span className="truncate text-[17px] font-semibold tracking-[-0.01em]">{level.title}</span>
          <span className="shrink-0 text-xs text-muted tabular-nums">{level.xp.toLocaleString('en-US')} XP</span>
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        <div
          className="h-1.5 overflow-hidden rounded-full bg-hover"
          role="progressbar"
          aria-label="Progress to the next level"
          aria-valuenow={Math.round(pct * 100)}
        >
          <XpBar pct={pct} />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted tabular-nums">
            {togo} XP to level {level.level + 1}
          </span>
          <StreakLine current={streak.current} counts={streak.todayCounts} />
        </div>
        <NextReward badge={next} />
      </div>
    </div>
  );

  if (h === 1)
    return (
      <div className="flex h-full items-center gap-4">
        <LevelRing pct={pct} level={level.level} size={w >= 2 ? 84 : 76} />
        {summary}
        {w >= 4 && (
          <div className="ml-2 grid shrink-0 grid-cols-5 gap-3 border-l border-border pl-5">
            {badges.slice(0, 5).map((b) => (
              <BadgeChip key={b.id} badge={b} />
            ))}
          </div>
        )}
      </div>
    );

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex items-center gap-4">
        <LevelRing pct={pct} level={level.level} size={92} />
        {summary}
      </div>
      <div className="mt-auto grid grid-cols-4 gap-2 border-t border-border pt-3">
        {badges.slice(0, 4).map((b) => (
          <BadgeChip key={b.id} badge={b} />
        ))}
      </div>
    </div>
  );
}

function XpBar({ pct }: { pct: number }) {
  const ready = useMounted();
  return (
    <div
      className="h-full rounded-full bg-accent transition-[width] duration-700 ease-out"
      style={{ width: `${(ready ? pct : 0) * 100}%` }}
    />
  );
}

// Rings: three closing rings, as a fitness app's.

const GOAL_KEY = 'stats.dailyGoal';

export function Rings({ block, projects }: BlockProps) {
  const goalValue = useSettingValue(GOAL_KEY);
  const goal = (typeof goalValue === 'number' && goalValue > 0 ? goalValue : 240) * 60;
  const { totals, streak, tasksThisWeek } = usePage(projects);
  const today = totals.get(localDay()) ?? 0;
  const rings = [
    {
      label: 'Today',
      value: hoursLabel(today),
      pct: today / goal,
      color: 'var(--color-accent)',
      r: 43,
      hint: `of ${hoursLabel(goal)}`,
    },
    {
      label: 'Streak',
      value: `${streak.current} d`,
      pct: streak.current / 7,
      color: 'var(--color-success)',
      r: 31,
      hint: `${hoursLabel(STREAK_MINIMUM)} a day`,
    },
    {
      label: 'Tasks',
      value: String(tasksThisWeek),
      pct: tasksThisWeek / 5,
      color: 'var(--color-warning)',
      r: 19,
      hint: 'done this week',
    },
  ];
  const art = (
    <svg
      viewBox="0 0 100 100"
      role="img"
      aria-label={rings.map((r) => `${r.label} ${r.value}`).join(', ')}
      className="aspect-square h-full max-h-full min-h-0 shrink-0"
    >
      {rings.map((r) => (
        <Arc key={r.label} r={r.r} width={9} pct={r.pct} color={r.color} />
      ))}
    </svg>
  );
  const legend = (
    <ul className="flex min-w-0 flex-1 flex-col justify-center gap-2.5">
      {rings.map((r) => (
        <li key={r.label} className="flex min-w-0 items-center gap-2">
          <span className="size-2 shrink-0 rounded-full" style={{ background: r.color }} />
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="flex items-baseline gap-1.5">
              <span className="text-[15px] font-semibold tracking-[-0.01em] tabular-nums">{r.value}</span>
              <span className="text-xs text-muted">{r.label}</span>
            </span>
            <span className="truncate text-[11px] text-faint">{r.hint}</span>
          </span>
        </li>
      ))}
    </ul>
  );
  if (block.w === 1 && block.h === 1) return <div className="flex h-full items-center justify-center">{art}</div>;
  if (block.h === 1)
    return (
      <div className="flex h-full items-center gap-5">
        {art}
        {legend}
      </div>
    );
  return (
    <div className="flex h-full flex-col gap-3">
      <Title>{block.title ?? 'Rings'}</Title>
      <div className="flex min-h-0 flex-1 items-center justify-center">{art}</div>
      <div className="grid grid-cols-3 gap-2 border-t border-border pt-3">
        {rings.map((r) => (
          <div key={r.label} className="flex min-w-0 flex-col leading-tight">
            <span className="flex items-center gap-1.5 text-xs text-muted">
              <span className="size-2 shrink-0 rounded-full" style={{ background: r.color }} />
              {r.label}
            </span>
            <span className="text-[15px] font-semibold tabular-nums">{r.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// Now working on.

type Started = { task: Task; project: Project; at: number };

function startedTasks(projects: Project[]): Started[] {
  return projects
    .flatMap((project) =>
      project.tasks
        .filter((t) => isStarted(t.status) && !t.archived)
        .map((task) => ({
          task,
          project,
          at: Math.max(task.createdAt, ...(task.activity ?? []).map((a) => a.at)),
        })),
    )
    .sort((a, b) => b.at - a.at);
}

const statusLabel = (task: Task) => STATUSES.find((s) => s.id === task.status)?.label ?? task.status;

export function Now({ block, projects, onOpenProject, editing }: BlockProps) {
  const started = useMemo(() => startedTasks(projects), [projects]);
  let limit = 1;
  if (block.h >= 2) limit = 4;
  else if (block.w >= 4) limit = 2;
  const [first, ...rest] = started;
  const today = first ? (first.project.time?.[localDay()] ?? 0) : 0;
  return (
    <div className="flex h-full flex-col gap-2.5">
      <Title aside={started.length > 1 ? `${started.length} in progress` : null}>
        <span className="flex items-center gap-1.5">
          <span className="relative flex size-1.5">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
            <span className="relative inline-flex size-1.5 rounded-full bg-success" />
          </span>
          {block.title ?? 'Now working on'}
        </span>
      </Title>
      {!first ? (
        <p className="my-auto text-xs text-muted">
          Nothing in progress. Start a task on a project’s board and it shows up here.
        </p>
      ) : (
        <>
          <button
            type="button"
            onClick={() => !editing && onOpenProject(first.project.id)}
            className="group flex min-h-0 flex-1 flex-col justify-between gap-2 text-left"
          >
            <span
              className={`font-semibold tracking-[-0.01em] group-hover:underline ${block.h >= 2 || block.w >= 4 ? 'line-clamp-3 text-[19px] leading-snug' : 'line-clamp-2 text-[15px] leading-snug'}`}
            >
              {first.task.title}
            </span>
            <span className="flex min-w-0 items-center gap-2 text-xs text-muted">
              <ProjectLogo project={first.project} className="size-5 shrink-0 bg-active text-[10px]" />
              <span className="truncate">{first.project.name}</span>
              <span className="rounded-full border border-border px-1.5 py-px text-[11px] whitespace-nowrap">
                {statusLabel(first.task)}
              </span>
              {today >= 60 && <span className="ml-auto shrink-0 tabular-nums">{hoursLabel(today)} today</span>}
            </span>
          </button>
          {limit > 1 && rest.length > 0 && (
            <ul className="flex flex-col divide-y divide-border border-t border-border">
              {rest.slice(0, limit - 1).map(({ task, project }) => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => !editing && onOpenProject(project.id)}
                    className="flex w-full items-center gap-2 py-1.5 text-left hover:text-foreground"
                  >
                    <span className="size-1.5 shrink-0 rounded-full bg-warning" />
                    <span className="truncate text-[13px]">{task.title}</span>
                    <span className="ml-auto shrink-0 truncate text-[11px] text-muted">{project.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

// Carousel.

const SLIDE_MS = 5500;

type Slide =
  | { kind: 'repo'; repo: GitHubRepoCard }
  | { kind: 'image'; url: string; caption: string; target: string | null };

export function Carousel({ block, gh, editing }: BlockProps) {
  const open = useOpen(editing);
  const slides: Slide[] =
    block.links.length > 0
      ? block.links.map((l) => ({ kind: 'image', url: l.url, caption: l.label, target: null }))
      : (gh && gh.pinned.length > 0 ? gh.pinned : (gh?.topRepos ?? [])).map((repo) => ({ kind: 'repo', repo }));
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const swipe = useRef<number | null>(null);
  const count = slides.length;
  const at = count === 0 ? 0 : index % count;
  const autoplay = count > 1 && !editing && !reducedMotion();
  const go = (to: number) => setIndex((to + count) % Math.max(count, 1));

  if (count === 0)
    return (
      <div className="flex h-full flex-col gap-2">
        <Title>{block.title ?? 'Carousel'}</Title>
        <p className="my-auto text-xs text-muted">
          Pin repositories on GitHub, or add pictures in the widget’s settings, and they turn here.
        </p>
      </div>
    );

  return (
    <div
      className="group/carousel relative -m-4 h-[calc(100%+2rem)] overflow-hidden"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onPointerDown={(e) => {
        swipe.current = e.clientX;
      }}
      onPointerUp={(e) => {
        const from = swipe.current;
        swipe.current = null;
        if (from === null || editing) return;
        if (e.clientX - from < -40) go(at + 1);
        else if (e.clientX - from > 40) go(at - 1);
      }}
    >
      <div
        className="flex h-full transition-transform duration-500 ease-[var(--ease-out-soft)]"
        style={{ transform: `translateX(-${at * 100}%)` }}
      >
        {slides.map((slide, i) => (
          <div key={i} className="h-full w-full shrink-0" aria-hidden={i !== at}>
            {slide.kind === 'repo' ? (
              <RepoSlide
                repo={slide.repo}
                tall={block.h >= 2}
                onOpen={open}
                index={i}
                total={count}
                title={block.title}
              />
            ) : (
              <img
                src={slide.url}
                alt={slide.caption}
                draggable={false}
                className="size-full object-cover"
                onClick={() => slide.target && open(slide.target)}
              />
            )}
            {slide.kind === 'image' && slide.caption && (
              <span className="absolute bottom-7 left-3 max-w-[calc(100%-1.5rem)] truncate rounded-md bg-black/55 px-2 py-1 text-xs text-white backdrop-blur">
                {slide.caption}
              </span>
            )}
          </div>
        ))}
      </div>

      {count > 1 && (
        <>
          <div className="absolute inset-x-3 bottom-2.5 flex gap-1" role="tablist" aria-label="Slides">
            {slides.map((_, i) => (
              <button
                key={i}
                type="button"
                role="tab"
                aria-selected={i === at}
                aria-label={`Slide ${i + 1}`}
                onClick={() => go(i)}
                className="group/bar h-3 min-w-0 flex-1 cursor-default"
              >
                <span className="mt-1.5 block h-[3px] overflow-hidden rounded-full bg-foreground/15">
                  {i === at && autoplay ? (
                    <span
                      key={`${at}-${count}`}
                      className="block h-full origin-left rounded-full bg-foreground/60"
                      style={{
                        animation: `ava-fill ${SLIDE_MS}ms linear forwards`,
                        animationPlayState: paused ? 'paused' : 'running',
                      }}
                      onAnimationEnd={() => go(at + 1)}
                    />
                  ) : (
                    <span className={`block h-full rounded-full ${i <= at ? 'bg-foreground/60' : ''}`} />
                  )}
                </span>
              </button>
            ))}
          </div>
          <div className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity duration-100 group-hover/carousel:opacity-100">
            {[
              { label: 'Previous', Icon: CaretLeftIcon, to: at - 1 },
              { label: 'Next', Icon: CaretRightIcon, to: at + 1 },
            ].map(({ label, Icon, to }) => (
              <button
                key={label}
                type="button"
                aria-label={label}
                onClick={() => go(to)}
                className="grid size-6 place-items-center rounded-md border border-border bg-panel/90 text-muted backdrop-blur hover:text-foreground"
              >
                <Icon className="size-3.5" />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function RepoSlide({
  repo,
  tall,
  onOpen,
  index,
  total,
  title,
}: {
  repo: GitHubRepoCard;
  tall: boolean;
  onOpen: (url: string) => void;
  index: number;
  total: number;
  title: string | null;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(repo.url)}
      className="relative isolate flex size-full flex-col gap-1.5 px-4 pt-4 pb-8 text-left"
    >
      {/* A wash of the language's colour in the corner, so a slide without a picture is not empty. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10"
        style={{
          background: `radial-gradient(90% 70% at 100% 0%, color-mix(in oklab, ${repo.languageColor ?? 'var(--color-accent)'} 16%, transparent), transparent 70%)`,
        }}
      />
      <span className="flex items-baseline text-xs font-medium text-muted">
        <span>{title ?? 'Pinned'}</span>
        <span className="ml-auto font-normal text-faint tabular-nums">
          {index + 1} / {total}
        </span>
      </span>
      <span className={`mt-auto truncate font-semibold tracking-[-0.02em] ${tall ? 'text-[26px]' : 'text-[19px]'}`}>
        {repo.name}
      </span>
      {repo.description && (
        <span className={`text-[13px] leading-snug text-muted ${tall ? 'line-clamp-4' : 'line-clamp-2'}`}>
          {repo.description}
        </span>
      )}
      <span className="mt-1 flex items-center gap-3 text-xs text-muted tabular-nums">
        {repo.language && (
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ background: repo.languageColor ?? 'var(--color-faint)' }}
            />
            <span className="truncate">{repo.language}</span>
          </span>
        )}
        <span className="flex items-center gap-1">
          <StarIcon className="size-3" />
          {formatCount(repo.stars)}
        </span>
        {repo.forks > 0 && (
          <span className="flex items-center gap-1">
            <GitForkIcon className="size-3" />
            {formatCount(repo.forks)}
          </span>
        )}
      </span>
    </button>
  );
}

// Quote.

export function Quote({ block, selected, editing, onUpdate }: BlockProps) {
  const big = block.h >= 2 || block.w >= 4;
  if (editing && selected)
    return (
      <div
        data-no-drag
        className="pointer-events-auto flex h-full cursor-text flex-col gap-1 overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <MarkdownEditor
          value={block.text ?? ''}
          label="Quote"
          placeholder="A line you live by…"
          onSave={(text) => onUpdate({ text: text.trim() === '' ? null : text })}
        />
      </div>
    );
  return (
    <figure className="flex h-full flex-col">
      <QuotesIcon className="size-4 shrink-0 text-faint" aria-hidden="true" />
      <blockquote
        className={`my-auto min-h-0 overflow-hidden font-medium tracking-[-0.01em] ${big ? 'text-[20px] leading-snug' : 'text-[15px] leading-snug'}`}
      >
        {block.text ? (
          <Markdown text={block.text} className="profile-quote" />
        ) : (
          <p className="text-xs text-muted">Select the widget and write a line you live by.</p>
        )}
      </blockquote>
      {block.title && (
        <figcaption className="shrink-0 truncate text-xs text-muted">
          <span className="text-faint">— </span>
          {block.title}
        </figcaption>
      )}
    </figure>
  );
}
