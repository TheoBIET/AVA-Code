import type { Project, Service, Task, TaskFields, TaskFilter, TaskPriority, TaskStatus } from './api';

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

/** Started and not done: the work under way, from in progress to waiting for merge. */
/** The fields of a task, to change some and send them all back. */
export function taskFields(task: Task): TaskFields {
  return {
    title: task.title,
    description: task.description,
    status: task.status,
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
    assignee: task.assignee ?? null,
    estimate: task.estimate ?? null,
  };
}

/** The story points a task can be given. */
export const ESTIMATES = [1, 2, 3, 5, 8, 13];

/** The points of the tasks, or null when none has an estimate. */
export function points(tasks: Task[]): number | null {
  const sized = tasks.filter((t) => t.estimate);
  return sized.length ? sized.reduce((sum, t) => sum + (t.estimate ?? 0), 0) : null;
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
  return (
    any(filter.statuses, (s) => task.status === s) &&
    any(filter.priorities, (p) => (p === 'none' ? task.priority === null : task.priority === p)) &&
    any(filter.services, (s) => (s === 'none' ? task.serviceIds.length === 0 : task.serviceIds.includes(s))) &&
    any(filter.versions, (v) => (v === 'none' ? !task.version : task.version === v)) &&
    any(filter.links, (l) => (l === 'none' ? !task.pullRequest && !task.issue : Boolean(task[l]))) &&
    any(filter.dues, (d) => dueIs(task, d)) &&
    any(filter.tags, (t) => (t === 'none' ? !task.tags?.length : Boolean(task.tags?.includes(t)))) &&
    any(filter.members, (m) => (m === 'none' ? !task.assignee : task.assignee === m))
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
 * The services a project shows: a monorepo split into sub-services is replaced by them, so its own row is hidden
 * while it has any.
 */
export function shownServices(services: Service[]): Service[] {
  const split = new Set(services.flatMap((s) => (s.parentId === null ? [] : [s.parentId])));
  return services.filter((s) => !split.has(s.id));
}
