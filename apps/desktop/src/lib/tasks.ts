import type {
  Project,
  Service,
  Task,
  TaskFields,
  TaskFilter,
  TaskPriority,
  TaskSize,
  TaskStatus,
  TaskType,
} from './api';

/** The board's columns, in order. */
export const STATUSES: { id: TaskStatus; label: string }[] = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'draft', label: 'Draft' },
  { id: 'todo', label: 'Todo' },
  { id: 'inProgress', label: 'In progress' },
  { id: 'inTesting', label: 'In testing' },
  { id: 'inReview', label: 'In review' },
  { id: 'waitingForMerge', label: 'Waiting for merge' },
  { id: 'done', label: 'Done' },
];

/** Task priorities, most pressing first. */
export const PRIORITIES: { id: TaskPriority; label: string }[] = [
  { id: 'urgent', label: 'Urgent' },
  { id: 'high', label: 'High' },
  { id: 'medium', label: 'Medium' },
  { id: 'low', label: 'Low' },
];

export { TASK_TYPES } from '@ava/ui/types.ts';

export const typeOf = (task: Task): TaskType => task.type ?? 'feature';

/**
 * The rule of the board, as the backend keeps it (`tasks::staff`): a task in progress always has someone on it. One
 * with no one gets `you`; whoever is on it stays.
 */
export function staffed<T extends Pick<Task, 'status' | 'assignees'>>(task: T): T {
  return task.status === 'inProgress' && !task.assignees?.length ? { ...task, assignees: ['you'] } : task;
}

/**
 * Every pull request of a task: its list, or the one link of an older file. The one link wins as the first, as
 * `Task::pulls` keeps it: a version of AVA from before the list changes only it.
 */
export function pullsOfTask(task: Pick<Task, 'pullRequest' | 'pullRequests'>): string[] {
  const list = [...(task.pullRequests ?? [])];
  if (task.pullRequest && list[0] !== task.pullRequest) {
    if (list.length) list[0] = task.pullRequest;
    else list.push(task.pullRequest);
  } else if (!task.pullRequest && list.length) list.shift();
  return [...new Set(list)];
}

/** Started and not done: the work under way, from in progress to waiting for merge. */
/** The fields of a task, to change some and send them all back. */
export function taskFields(task: Task): TaskFields {
  return {
    title: task.title,
    description: task.description,
    status: task.status,
    type: typeOf(task),
    serviceId: task.serviceId,
    serviceIds: task.serviceIds,
    priority: task.priority,
    pullRequest: task.pullRequest,
    issue: task.issue,
    version: task.version,
    due: task.due,
    archived: task.archived ?? false,
    tags: task.tags ?? [],
    blockedBy: task.blockedBy ?? [],
    assignees: task.assignees ?? [],
    size: task.size ?? null,
  };
}

/**
 * The sizes a task can have, smallest first: what each stands for in work, and its points in a parent's total (the
 * thresholds time estimates were migrated with, `tasks::Size`).
 */
export const SIZES: { id: TaskSize; label: string; hint: string; points: number }[] = [
  { id: 'XS', label: 'XS', hint: 'Up to 30 minutes', points: 1 },
  { id: 'S', label: 'S', hint: 'Up to 2 hours', points: 2 },
  { id: 'M', label: 'M', hint: 'Up to a day', points: 3 },
  { id: 'L', label: 'L', hint: 'Up to 3 days', points: 5 },
  { id: 'XL', label: 'XL', hint: 'More than 3 days', points: 8 },
];

/** What a size counts for in a parent's total: XS 1, S 2, M 3, L 5, XL 8. */
export function pointsOf(size: TaskSize | null | undefined): number {
  return SIZES.find((s) => s.id === size)?.points ?? 0;
}

/** `13 pts`, `1 pt`. */
export function formatPoints(points: number): string {
  return `${points} pt${points === 1 ? '' : 's'}`;
}

/** Minutes as ClickUp writes them: `2h 30m`, `45m`, `3h`. */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/**
 * A task's size, and its points with its sub-tasks' at every depth (done ones included, archived ones not). `points` is
 * null when neither the task nor a sub-task has a size; `fromSubTasks` says whether sub-tasks add any.
 */
export function sizeOf(
  tasks: Task[],
  task: Task,
): { own: TaskSize | null; points: number | null; fromSubTasks: boolean } {
  const own = task.size ?? null;
  let points: number | null = own ? pointsOf(own) : null;
  let fromSubTasks = false;
  const walk = (id: string) => {
    for (const sub of tasks) {
      if (sub.parentId !== id || sub.archived) continue;
      if (sub.size) {
        points = (points ?? 0) + pointsOf(sub.size);
        fromSubTasks = true;
      }
      walk(sub.id);
    }
  };
  walk(task.id);
  return { own, points, fromSubTasks };
}

/**
 * A task's assignees with its sub-tasks', counted as its size is: at every depth, done ones included, archived
 * ones not. `own` are the task's, `fromSubTasks` the sub-tasks' people it does not have, `all` both, its own first.
 */
export function assigneesOf(tasks: Task[], task: Task): { own: string[]; fromSubTasks: string[]; all: string[] } {
  const own = task.assignees ?? [];
  const found = new Set(own);
  const fromSubTasks: string[] = [];
  const walk = (id: string) => {
    for (const sub of tasks) {
      if (sub.parentId !== id || sub.archived) continue;
      for (const person of sub.assignees ?? []) {
        if (found.has(person)) continue;
        found.add(person);
        fromSubTasks.push(person);
      }
      walk(sub.id);
    }
  };
  walk(task.id);
  return { own, fromSubTasks, all: [...own, ...fromSubTasks] };
}

/** The tasks' sizes with their sub-tasks', in points; null when none has one. */
export function pointsTotal(tasks: Task[], all: Task[]): number | null {
  const totals = tasks.map((t) => sizeOf(all, t).points).filter((n): n is number => n !== null);
  return totals.length ? totals.reduce((a, b) => a + b, 0) : null;
}

/** A task's key: `STO-12`; empty until it is numbered. */
export function keyOf(project: Project, task: Task): string {
  return task.number ? `${project.key || 'TSK'}-${task.number}` : '';
}

/** The items of the description's Markdown task list (`- [ ]`, `- [x]`), done and in all. */
export function checklist(description: string): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const line of description.split('\n')) {
    const item = /^\s*[-*+] \[( |x|X)\] /.exec(line);
    if (!item) continue;
    total += 1;
    if (item[1] !== ' ') done += 1;
  }
  return { done, total };
}

/** The most tasks the column should hold, when the project sets one. */
export function wipLimit(project: Project, status: TaskStatus): number | null {
  const limits = project.settings?.['board.wipLimits'];
  if (!limits || typeof limits !== 'object') return null;
  const limit = Object.entries(limits).find(([key]) => key === status)?.[1];
  return typeof limit === 'number' && limit > 0 ? limit : null;
}

/** The versions tasks name, newest first (numbers compared as numbers). */
export function versionsOf(tasks: Task[]): string[] {
  const names = [...new Set(tasks.flatMap((t) => (t.version ? [t.version] : [])))];
  return names.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

/** The services a task is about, in its order. */
export function servicesOf(project: Project, task: Task): Service[] {
  return task.serviceIds.flatMap((id) => project.services.find((s) => s.id === id) ?? []);
}

/** Does the task pass the filter? Empty lists let everything through. */
export function matches(project: Project, task: Task, filter: TaskFilter): boolean {
  if (Boolean(task.archived) !== Boolean(filter.archived)) return false;
  const text = filter.text?.trim().toLowerCase();
  if (text && !`${task.title}\n${task.description}`.toLowerCase().includes(text) && !keyMatches(project, task, text))
    return false;
  const any = <T>(list: T[] | undefined, test: (value: T) => boolean) => !list?.length || list.some(test);
  // A parent counts for its sub-tasks' people, as its size counts their points.
  const people = () => assigneesOf(project.tasks, task).all;
  return (
    any(filter.statuses, (s) => task.status === s) &&
    any(filter.types, (k) => typeOf(task) === k) &&
    any(filter.priorities, (p) => (p === 'none' ? task.priority === null : task.priority === p)) &&
    any(filter.services, (s) => (s === 'none' ? task.serviceIds.length === 0 : task.serviceIds.includes(s))) &&
    any(filter.versions, (v) => (v === 'none' ? !task.version : task.version === v)) &&
    any(filter.links, (l) => (l === 'none' ? !task.pullRequest && !task.issue : Boolean(task[l]))) &&
    any(filter.dues, (d) => dueIs(task, d)) &&
    any(filter.tags, (t) => (t === 'none' ? !task.tags?.length : Boolean(task.tags?.includes(t)))) &&
    any(filter.members, (m) => (m === 'none' ? people().length === 0 : people().includes(m)))
  );
}

/** `STO-12` or `12` finds the task. */
function keyMatches(project: Project, task: Task, text: string): boolean {
  if (!task.number) return false;
  return keyOf(project, task).toLowerCase() === text || String(task.number) === text;
}

/** Today as `YYYY-MM-DD`, in local time. */
export function today(offset = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Late and not done, due within seven days, or without a date. */
function dueIs(task: Task, when: 'overdue' | 'week' | 'none'): boolean {
  if (when === 'none') return !task.due;
  if (!task.due) return false;
  if (when === 'overdue') return task.due < today() && task.status !== 'done';
  return task.due >= today() && task.due <= today(7);
}

/** A due date, short: Today, Tomorrow, or 12 Dec; late when past and not done. */
export function dueLabel(task: Task): { text: string; late: boolean } | null {
  if (!task.due) return null;
  const late = task.due < today() && task.status !== 'done';
  if (task.due === today()) return { text: 'Today', late };
  if (task.due === today(1)) return { text: 'Tomorrow', late };
  const [y, m, d] = task.due.split('-').map(Number);
  const date = new Date(y ?? 0, (m ?? 1) - 1, d ?? 1);
  return { text: date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), late };
}

/** How many conditions the filter sets (the search aside). */
export function filterCount(filter: TaskFilter): number {
  return [
    filter.statuses,
    filter.types,
    filter.priorities,
    filter.services,
    filter.versions,
    filter.links,
    filter.dues,
    filter.tags,
    filter.members,
  ].reduce((n, list) => n + (list?.length ? 1 : 0), filter.archived ? 1 : 0);
}

export function isStarted(status: TaskStatus): boolean {
  return status === 'inProgress' || status === 'inTesting' || status === 'inReview' || status === 'waitingForMerge';
}

export function subTasks(tasks: Task[], id: string): Task[] {
  return tasks.filter((t) => t.parentId === id);
}

/** The task's parents, the board task first. */
export function ancestors(tasks: Task[], task: Task): Task[] {
  const parent = tasks.find((t) => t.id === task.parentId);
  return parent ? [...ancestors(tasks, parent), parent] : [];
}

/** Direct sub-tasks done, out of all of them. */
export function progress(tasks: Task[], id: string): { done: number; total: number } {
  const subs = subTasks(tasks, id);
  return { done: subs.filter((t) => t.status === 'done').length, total: subs.length };
}

/**
 * How far along a task is, for the bar along its card or row: its direct sub-tasks done and its checklist items
 * ticked, together, as `parts` asks. `label` says each in words ("3 of 5 sub-tasks done, 1 of 2 checklist items");
 * null when there is nothing to count.
 */
export function workProgress(
  tasks: Task[],
  task: Task,
  parts: { subTasks: boolean; checklist: boolean } = { subTasks: true, checklist: true },
): { done: number; total: number; label: string } | null {
  const subs = parts.subTasks ? progress(tasks, task.id) : { done: 0, total: 0 };
  const list = parts.checklist ? checklist(task.description) : { done: 0, total: 0 };
  const total = subs.total + list.total;
  if (total === 0) return null;
  const words = [
    subs.total > 0 && `${subs.done} of ${subs.total} sub-task${subs.total === 1 ? '' : 's'} done`,
    list.total > 0 && `${list.done} of ${list.total} checklist item${list.total === 1 ? '' : 's'} ticked`,
  ].filter(Boolean);
  return { done: subs.done + list.done, total, label: words.join(', ') };
}

/**
 * The services a project shows: a monorepo split into sub-services is replaced by them, so its own row is hidden
 * while it has any.
 */
export function shownServices(services: Service[]): Service[] {
  const split = new Set(services.flatMap((s) => (s.parentId === null ? [] : [s.parentId])));
  return services.filter((s) => !split.has(s.id));
}
