import type { Project, Task } from './api';
import { isDone } from './tasks';
import { localDay } from './timeTracking';

/**
 * The numbers of the Home overview, all computed from what AVA already records: the time spent per project and day
 * (focused and active, as WakaTime counts it), where it went in the editor, and when tasks reached Done.
 */

/** A day counts toward the streak from this much tracked time. */
export const STREAK_MINIMUM = 15 * 60;

export const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` of `n` days before `from` (0 is that day). */
export function dayBefore(n: number, from = new Date()): string {
  const date = new Date(from);
  date.setDate(date.getDate() - n);
  return localDay(date);
}

/** Seconds per day, every project added up. */
export function dailyTotals(projects: Project[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const project of projects)
    for (const [day, seconds] of Object.entries(project.time ?? {})) totals.set(day, (totals.get(day) ?? 0) + seconds);
  return totals;
}

/** The last `count` days, oldest first, with each project's seconds. */
export function daysByProject(
  projects: Project[],
  count: number,
): { day: string; byProject: Record<string, number> }[] {
  return Array.from({ length: count }, (_, i) => {
    const day = dayBefore(count - 1 - i);
    const byProject: Record<string, number> = {};
    for (const project of projects) {
      const seconds = project.time?.[day] ?? 0;
      if (seconds > 0) byProject[project.id] = seconds;
    }
    return { day, byProject };
  });
}

/** The current streak (days in a row with enough time, today counting once it has some) and the best one. */
export function streaks(totals: Map<string, number>): { current: number; best: number; todayCounts: boolean } {
  const active = (day: string) => (totals.get(day) ?? 0) >= STREAK_MINIMUM;
  const todayCounts = active(dayBefore(0));
  let current = 0;
  for (let n = todayCounts ? 0 : 1; active(dayBefore(n)); n += 1) current += 1;
  const days = [...totals.keys()].filter(active).sort();
  let best = 0;
  let run = 0;
  let previous: number | null = null;
  for (const day of days) {
    const at = new Date(`${day}T12:00:00`).getTime();
    run = previous !== null && Math.round((at - previous) / DAY_MS) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    previous = at;
  }
  return { current, best: Math.max(best, current), todayCounts };
}

/** Sum of a record of seconds over the given days. */
function sumDays(totals: Map<string, number>, from: number, to: number): number {
  let sum = 0;
  for (let n = from; n <= to; n += 1) sum += totals.get(dayBefore(n)) ?? 0;
  return sum;
}

/** The last seven days against the seven before. */
export function weekOverWeek(totals: Map<string, number>): { week: number; previous: number } {
  return { week: sumDays(totals, 0, 6), previous: sumDays(totals, 7, 13) };
}

/** When each task reached Done, from its activity log (the last time, if it went back and forth). */
export function doneDates(tasks: Task[], project?: Pick<Project, 'workflow'>): number[] {
  return tasks.flatMap((task) => {
    if (!isDone(project, task.status)) return [];
    const done = (task.activity ?? []).filter((a) => a.action === 'status' && a.to === task.status).at(-1);
    return done ? [done.at] : [];
  });
}

/** Seconds by name (language, file, branch, hour) over the days given, every project added up. */
export function detailTotals(
  projects: Project[],
  days: string[],
  kind: 'languages' | 'files' | 'branches' | 'hours',
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const project of projects)
    for (const day of days)
      for (const [name, seconds] of Object.entries(project.timeDetail?.[day]?.[kind] ?? {}))
        totals.set(name, (totals.get(name) ?? 0) + seconds);
  return totals;
}

/** Experience: a point per minute of tracked time, 30 per task shipped. */
export const XP_PER_TASK = 30;

export type Level = { level: number; title: string; xp: number; into: number; span: number };

const TITLES = ['Apprentice', 'Tinkerer', 'Builder', 'Maker', 'Shipper', 'Architect', 'Virtuoso', 'Legend'];

/** Each level takes longer: level n needs 120·(n−1)² points (2 hours for level 2, 8 for level 3, 18 for level 4…). */
export function levelOf(xp: number): Level {
  const level = Math.floor(Math.sqrt(xp / 120)) + 1;
  const start = 120 * (level - 1) ** 2;
  const next = 120 * level ** 2;
  const title = TITLES[Math.min(TITLES.length - 1, Math.floor((level - 1) / 4))] ?? 'Legend';
  return { level, title, xp, into: xp - start, span: next - start };
}

export type Achievement = {
  id: string;
  name: string;
  /** What earns it. */
  goal: string;
  /** 0 to 1; 1 is earned. */
  progress: number;
  /** "12 / 30", shown while locked. */
  detail: string;
};

/** The badges, each with its progress: earned ones first, then the closest to being earned. */
export function achievements(input: {
  totals: Map<string, number>;
  best: number;
  tasksDone: number;
  languages: number;
  hours: Map<string, number>;
  projectsInADay: number;
  agentSessions: number;
}): Achievement[] {
  const allSeconds = [...input.totals.values()].reduce((a, b) => a + b, 0);
  const bestDay = Math.max(0, ...input.totals.values());
  const night = [0, 1, 2, 3, 4].reduce((sum, h) => sum + (input.hours.get(String(h)) ?? 0), 0);
  const morning = [5, 6].reduce((sum, h) => sum + (input.hours.get(String(h)) ?? 0), 0);
  const make = (id: string, name: string, goal: string, value: number, target: number, unit = ''): Achievement => ({
    id,
    name,
    goal,
    progress: Math.min(1, value / target),
    detail: `${Math.min(Math.floor(value), target)} / ${target}${unit}`,
  });
  const list = [
    make('first-hour', 'First hour', 'An hour of work tracked in AVA', allSeconds / 3600, 1, ' h'),
    make('marathon', 'Marathon', 'Six hours in a single day', bestDay / 3600, 6, ' h'),
    make('week-streak', 'On a roll', 'A seven-day streak', input.best, 7, ' days'),
    make('month-streak', 'Unstoppable', 'A thirty-day streak', input.best, 30, ' days'),
    make('century', 'Century', 'A hundred hours in all', allSeconds / 3600, 100, ' h'),
    make('shipper', 'Shipper', 'Ten tasks moved to Done', input.tasksDone, 10),
    make('factory', 'Factory', 'A hundred tasks moved to Done', input.tasksDone, 100),
    make('polyglot', 'Polyglot', 'Five languages edited in one week', input.languages, 5),
    make('night-owl', 'Night owl', 'An hour of work between midnight and 5', night / 3600, 1, ' h'),
    make('early-bird', 'Early bird', 'An hour of work between 5 and 7 in the morning', morning / 3600, 1, ' h'),
    make('juggler', 'Juggler', 'Three projects worked on in one day', input.projectsInADay, 3),
    make('conductor', 'Conductor', 'Fifty agent sessions in a month', input.agentSessions, 50),
  ];
  return list.sort((a, b) => Number(b.progress === 1) - Number(a.progress === 1) || b.progress - a.progress);
}

/** The most projects with tracked time on one day. */
export function mostProjectsInADay(projects: Project[]): number {
  const counts = new Map<string, number>();
  for (const project of projects)
    for (const [day, seconds] of Object.entries(project.time ?? {}))
      if (seconds >= 5 * 60) counts.set(day, (counts.get(day) ?? 0) + 1);
  return Math.max(0, ...counts.values());
}

/** `2 h 05` or `35 min`. */
export function hoursLabel(seconds: number): string {
  if (seconds < 60) return '0 min';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
}

/** What the page's game widgets show: the streak, the level and the badges, from AVA's own records. */
export function gameOf(projects: Project[]) {
  const totals = dailyTotals(projects);
  const streak = streaks(totals);
  const done = projects.flatMap((p) => doneDates(p.tasks, p));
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
    agentSessions: 0,
  });
  const weekAgo = Date.now() - 7 * DAY_MS;
  return {
    totals,
    streak,
    level,
    badges,
    tasksDone: done.length,
    tasksThisWeek: done.filter((at) => at >= weekAgo).length,
  };
}
