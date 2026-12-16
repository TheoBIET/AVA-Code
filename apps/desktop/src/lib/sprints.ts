import type { BurnDay, Project, Sprint, SprintLoad, SprintRollover, SprintStats, Task, TaskActivity } from './api';
import { isDone, pointsOf, today } from './tasks';

/**
 * Sprints, for the projects that turn them on (`sprints.rs` keeps them; this file reads them the same way for the UI):
 * the numbers come from the tasks' sizes as points, each task its own size, a task's points shared out between its
 * assignees, the burndown from the day each task reached a done column.
 */

type HasSprints = Pick<Project, 'sprints'> | null | undefined;

/** The most days a sprint lasts (`sprints::MAX_DAYS`). */
export const MAX_SPRINT_DAYS = 92;
/** How many closed sprints the average velocity reads (`sprints::VELOCITY_SPAN`). */
export const VELOCITY_SPAN = 3;

/** Whether the project uses sprints: nothing of them shows otherwise. */
export const sprintsOn = (project: HasSprints): boolean => Boolean(project?.sprints?.enabled);

/** The project's sprints, by their first day (then the order they were made). */
export function sprintsOf(project: HasSprints): Sprint[] {
  const list = project?.sprints?.list ?? [];
  return list
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.start.localeCompare(b.s.start) || a.i - b.i)
    .map(({ s }) => s);
}

/** The sprint under way, if one is. */
export const currentSprint = (project: HasSprints): Sprint | null =>
  project?.sprints?.list.find((s) => s.state === 'active') ?? null;

/** The sprints tasks can still be planned into: under way first, then the planned ones by date. */
export const openSprints = (project: HasSprints): Sprint[] =>
  sprintsOf(project)
    .filter((s) => s.state !== 'closed')
    .sort((a, b) => Number(b.state === 'active') - Number(a.state === 'active'));

/** The sprint a task is planned into. */
export function sprintOf(project: HasSprints, task: Pick<Task, 'sprintId'>): Sprint | null {
  if (!task.sprintId) return null;
  return project?.sprints?.list.find((s) => s.id === task.sprintId) ?? null;
}

const DAY = 86_400_000;

/** `YYYY-MM-DD` as a day count, free of time zones. */
function dayNumber(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY;
}

function dayText(n: number): string {
  return new Date(n * DAY).toISOString().slice(0, 10);
}

/** `day` moved by `days`. */
export function addDays(day: string, days: number): string {
  const n = dayNumber(day);
  return n === null ? day : dayText(n + days);
}

/** How many days from `from` to `to`: 0 for the same day. */
export function daysBetween(from: string, to: string): number {
  const [a, b] = [dayNumber(from), dayNumber(to)];
  return a === null || b === null ? 0 : b - a;
}

/** The local day of a time in milliseconds, `YYYY-MM-DD`. */
function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The day a done task reached a done column: its last move into one, else the day it was made. */
export function doneOn(project: Pick<Project, 'workflow'>, task: Task): string | null {
  if (!isDone(project, task.status)) return null;
  const moves: TaskActivity[] = (task.activity ?? []).filter(
    (a) => a.action === 'status' && Boolean(a.to) && isDone(project, a.to ?? ''),
  );
  return localDay(moves.at(-1)?.at ?? task.createdAt);
}

/** A sprint's tasks, archived ones left out. */
const tasksOf = (project: Pick<Project, 'tasks'>, id: string) =>
  project.tasks.filter((t) => !t.archived && t.sprintId === id);

/** A sprint's numbers: kept as they were for a closed one, from its tasks for the others, up to `on` (today). */
export function sprintStats(
  project: Pick<Project, 'tasks' | 'workflow'>,
  sprint: Sprint,
  on: string = today(),
): SprintStats {
  if (sprint.state === 'closed' && sprint.result) return sprint.result;
  return computeStats(project, sprint, tasksOf(project, sprint.id), on);
}

/** The numbers of a sprint holding `tasks` (`sprints::compute`). */
export function computeStats(
  project: Pick<Project, 'workflow'>,
  sprint: Sprint,
  tasks: Task[],
  on: string,
): SprintStats {
  const done = tasks.map((t) => doneOn(project, t));
  const points = (t: Task) => pointsOf(t.size);
  const scope = tasks.reduce((n, t) => n + points(t), 0);
  const completed = tasks.reduce((n, t, i) => n + (done[i] ? points(t) : 0), 0);
  const committed = sprint.state === 'planned' ? scope : (sprint.committed ?? scope);

  const members: SprintLoad[] = Object.entries(sprint.capacity)
    // In the ids' order, as the backend keeps them.
    .sort(([a], [b]) => Number(a > b) - Number(a < b))
    .map(([id, capacity]) => ({ id, capacity, planned: 0, completed: 0 }));
  let unassigned = 0;
  tasks.forEach((task, i) => {
    const assignees = task.assignees ?? [];
    if (assignees.length === 0) {
      unassigned += points(task);
      return;
    }
    const share = points(task) / assignees.length;
    for (const id of assignees) {
      let load = members.find((m) => m.id === id);
      if (!load) {
        load = { id, capacity: null, planned: 0, completed: 0 };
        members.push(load);
      }
      load.planned += share;
      if (done[i]) load.completed += share;
    }
  });

  const burndown: BurnDay[] = [];
  const length = Math.min(Math.max(daysBetween(sprint.start, sprint.end), 0), MAX_SPRINT_DAYS - 1);
  if (dayNumber(sprint.start) !== null && dayNumber(sprint.end) !== null) {
    for (let i = 0; i <= length; i++) {
      const day = addDays(sprint.start, i);
      const remaining =
        day <= on
          ? scope - tasks.reduce((n, t, j) => n + (done[j] && (done[j] ?? '') <= day ? points(t) : 0), 0)
          : null;
      burndown.push({ day, remaining, ideal: length === 0 ? 0 : (committed * (length - i)) / length });
    }
  }

  return {
    committed,
    scope,
    completed,
    tasks: tasks.length,
    doneTasks: done.filter(Boolean).length,
    unsizedTasks: tasks.filter((t) => !t.size).length,
    capacity: Object.values(sprint.capacity).reduce((n, c) => n + c, 0),
    members,
    unassigned,
    burndown,
    taskIds: tasks.map((t) => t.id),
  };
}

export type VelocityPoint = { sprintId: string; name: string; committed: number; completed: number };

/** The closed sprints, oldest first, with what each committed to and completed. */
export function velocityOf(project: Pick<Project, 'sprints' | 'tasks' | 'workflow'>): VelocityPoint[] {
  return (project.sprints?.list ?? [])
    .filter((s) => s.state === 'closed')
    .sort((a, b) => a.end.localeCompare(b.end) || (a.closedAt ?? 0) - (b.closedAt ?? 0))
    .map((s) => {
      const stats = sprintStats(project, s);
      return { sprintId: s.id, name: s.name, committed: stats.committed, completed: stats.completed };
    });
}

/** The points the last closed sprints completed on average; null before the first closes. */
export function averageVelocity(velocity: VelocityPoint[]): number | null {
  const last = velocity.slice(-VELOCITY_SPAN);
  return last.length ? last.reduce((n, v) => n + v.completed, 0) / last.length : null;
}

/** The sprint after `after` as suggested: the next number, from the day after it ends, as long as it lasts. */
export function followingSprint(project: HasSprints, after: Sprint | null, on: string = today()): Sprint {
  const list = project?.sprints?.list ?? [];
  const start = after ? addDays(after.end, 1) : on;
  const days = after ? Math.max(daysBetween(after.start, after.end), 0) : 13;
  let n = list.length + 1;
  while (list.some((s) => s.name.toLowerCase() === `sprint ${n}`)) n++;
  return {
    id: '',
    name: `Sprint ${n}`,
    start,
    end: addDays(start, days),
    goal: '',
    state: 'planned',
    capacity: { ...after?.capacity },
  };
}

/** The sprint a new one should follow: the latest by its last day. */
export const lastSprint = (project: HasSprints): Sprint | null =>
  [...(project?.sprints?.list ?? [])].sort((a, b) => a.end.localeCompare(b.end)).at(-1) ?? null;

/** How a sprint stands in words: `3 days left`, `Starts in 2 days`, `Ended 4 Dec`. */
export function sprintTiming(sprint: Sprint, on: string = today()): string {
  if (sprint.state === 'closed') return `Closed · ${formatDay(sprint.end)}`;
  const toStart = daysBetween(on, sprint.start);
  const toEnd = daysBetween(on, sprint.end);
  if (toStart > 0) return `Starts in ${toStart} day${toStart === 1 ? '' : 's'}`;
  if (toEnd < 0) return `Ended ${-toEnd} day${toEnd === -1 ? '' : 's'} ago`;
  if (toEnd === 0) return 'Last day';
  return `${toEnd} day${toEnd === 1 ? '' : 's'} left`;
}

/** `4 Dec`. */
export function formatDay(day: string): string {
  const n = dayNumber(day);
  if (n === null) return day;
  return new Date(n * DAY).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** `4 – 17 Dec`. */
export const sprintDates = (sprint: Pick<Sprint, 'start' | 'end'>): string =>
  `${formatDay(sprint.start)} – ${formatDay(sprint.end)}`;

/** Points with one decimal at most: `7.5`, `3`. */
export const formatShare = (n: number): string => String(Math.round(n * 10) / 10);

/**
 * Everything a page about the project's sprints shows, as data: the one under way (else the next planned) with its
 * numbers, the planned ones and the velocity. What the Overview pages' Sprint planning and Sprint review templates
 * read. Null when the project doesn't use sprints.
 */
export function sprintReport(project: Project, on: string = today()) {
  if (!sprintsOn(project)) return null;
  const all = sprintsOf(project);
  const focus = currentSprint(project) ?? all.find((s) => s.state === 'planned') ?? null;
  const velocity = velocityOf(project);
  const lastClosed = [...all].reverse().find((s) => s.state === 'closed') ?? null;
  return {
    focus: focus ? { sprint: focus, stats: sprintStats(project, focus, on) } : null,
    lastClosed: lastClosed ? { sprint: lastClosed, stats: sprintStats(project, lastClosed, on) } : null,
    planned: all.filter((s) => s.state === 'planned'),
    closed: all.filter((s) => s.state === 'closed'),
    velocity,
    averageVelocity: averageVelocity(velocity),
  };
}

export type SprintReport = NonNullable<ReturnType<typeof sprintReport>>;

/** A sprint as the backend checks it (`sprints::cleaned`): the error, or null when it reads. */
export function sprintProblem(project: HasSprints, sprint: Pick<Sprint, 'id' | 'name' | 'start' | 'end'>) {
  if (!sprint.name.trim()) return 'A sprint has a name.';
  const [start, end] = [dayNumber(sprint.start), dayNumber(sprint.end)];
  if (start === null || end === null) return 'A sprint has a first and a last day.';
  if (end < start) return 'A sprint ends on or after the day it starts.';
  if (end - start >= MAX_SPRINT_DAYS) return `A sprint lasts ${MAX_SPRINT_DAYS} days at most.`;
  const name = sprint.name.trim().toLowerCase();
  if (project?.sprints?.list.some((s) => s.id !== sprint.id && s.name.trim().toLowerCase() === name))
    return `Another sprint is named “${sprint.name.trim()}”.`;
  return null;
}

/**
 * Closes a sprint in a project held in memory (the browser's sample backend, `sprints::close`): its numbers kept, its
 * unfinished tasks moved on, each noting it.
 */
export function closedIn(project: Project, sprintId: string, rollover: SprintRollover, on: string, actor = 'you') {
  const list = project.sprints?.list ?? [];
  const sprint = list.find((s) => s.id === sprintId);
  if (!sprint) throw new Error('This project has no such sprint.');
  if (sprint.state === 'closed') throw new Error(`${sprint.name} is already closed.`);
  let sprints = [...list];
  let to: string | null = null;
  if (rollover.to === 'sprint') {
    const target = list.find((s) => s.id === rollover.sprintId);
    if (!target || target.id === sprintId || target.state === 'closed')
      throw new Error('Pick a sprint to come for the unfinished tasks.');
    to = target.id;
  } else if (rollover.to === 'new') {
    const next = { ...followingSprint(project, sprint, on), id: crypto.randomUUID().slice(0, 8) };
    sprints.push(next);
    to = next.id;
  }
  const result = computeStats(project, sprint, tasksOf(project, sprintId), on);
  if (sprint.state === 'planned') result.committed = result.scope;
  const toName = sprints.find((s) => s.id === to)?.name ?? null;
  const now = Date.now();
  const tasks = project.tasks.map((t) =>
    t.sprintId === sprintId && !t.archived && !isDone(project, t.status)
      ? {
          ...t,
          sprintId: to,
          activity: [...(t.activity ?? []), { at: now, actor, action: 'sprint', from: sprint.name, to: toName }],
        }
      : t,
  );
  sprints = sprints.map((s) =>
    s.id === sprintId
      ? {
          ...s,
          state: 'closed' as const,
          closedAt: now,
          startedAt: s.startedAt ?? now,
          committed: result.committed,
          result,
        }
      : s,
  );
  return { ...project, tasks, sprints: { enabled: project.sprints?.enabled ?? true, list: sprints } };
}
