import type {
  ColumnCategory,
  Project,
  Service,
  Task,
  TaskFields,
  TaskFilter,
  TaskPriority,
  TaskSize,
  TaskStatus,
  TaskType,
  WorkflowColumn,
} from './api';
import { propertiesMatch, propertyFilterCount } from './properties';

/** The default workflow: the board's columns when the project has none of its own (`workflow.rs`). */
export const DEFAULT_WORKFLOW: WorkflowColumn[] = [
  { id: 'backlog', name: 'Backlog', category: 'backlog' },
  { id: 'draft', name: 'Draft', category: 'backlog' },
  { id: 'todo', name: 'Todo', category: 'todo' },
  { id: 'inProgress', name: 'In progress', category: 'started' },
  { id: 'inTesting', name: 'In testing', category: 'started' },
  { id: 'inReview', name: 'In review', category: 'review' },
  { id: 'waitingForMerge', name: 'Waiting for merge', category: 'review' },
  { id: 'done', name: 'Done', category: 'done' },
];

/** What each category is called, in the order a board runs. */
export const CATEGORIES: { id: ColumnCategory; label: string; detail: string }[] = [
  { id: 'backlog', label: 'Backlog', detail: 'Not ready to start' },
  { id: 'todo', label: 'Todo', detail: 'Ready, not started' },
  { id: 'started', label: 'Started', detail: 'Being worked on' },
  { id: 'review', label: 'Review', detail: 'Waiting for someone to look at it' },
  { id: 'done', label: 'Done', detail: 'Finished' },
];

type HasWorkflow = Pick<Project, 'workflow'> | null | undefined;

/** The project's columns, in order: its own, or the default eight. */
export function columnsOf(project: HasWorkflow): WorkflowColumn[] {
  return project?.workflow?.length ? project.workflow : DEFAULT_WORKFLOW;
}

/**
 * The columns to pick from and to show on the board: the hidden ones left out, but the one `current` is in (a task can
 * sit in a hidden column).
 */
export function shownColumns(project: HasWorkflow, current?: TaskStatus): WorkflowColumn[] {
  return columnsOf(project).filter((c) => !c.hidden || c.id === current);
}

/**
 * The column a status is in. One the workflow lacks (from a shared board whose columns changed since) reads as its
 * default column, else as a todo column of its own name.
 */
export function columnOf(project: HasWorkflow, status: TaskStatus): WorkflowColumn {
  return (
    columnsOf(project).find((c) => c.id === status) ??
    DEFAULT_WORKFLOW.find((c) => c.id === status) ?? { id: status, name: status, category: 'todo' }
  );
}

export function categoryOf(project: HasWorkflow, status: TaskStatus): ColumnCategory {
  return columnOf(project, status).category;
}

export function statusLabel(project: HasWorkflow, status: TaskStatus): string {
  return columnOf(project, status).name;
}

export function isDone(project: HasWorkflow, status: TaskStatus): boolean {
  return categoryOf(project, status) === 'done';
}

/** The project's own column for a status: itself, or the first of its kind when the project lacks it. */
export function ownColumn(project: HasWorkflow, status: TaskStatus): TaskStatus {
  return columnsOf(project).some((c) => c.id === status) ? status : firstOf(project, categoryOf(project, status));
}

/** The first column of a category, the shown ones first. */
export function firstOf(project: HasWorkflow, category: ColumnCategory): TaskStatus {
  const of = columnsOf(project).filter((c) => c.category === category);
  return (
    of.find((c) => !c.hidden)?.id ?? of[0]?.id ?? DEFAULT_WORKFLOW.find((c) => c.category === category)?.id ?? 'todo'
  );
}

/** Where work starts (in progress by default): a task in it always has someone on it. */
export const startColumn = (project: HasWorkflow): TaskStatus => firstOf(project, 'started');

/** Where finished work goes to be looked at (in review by default). */
export const reviewColumn = (project: HasWorkflow): TaskStatus => firstOf(project, 'review');

/** Where done work goes. */
export const doneColumn = (project: HasWorkflow): TaskStatus => firstOf(project, 'done');

/** A new column's id: its name in camelCase, numbered when taken (`workflow::id_from`). */
export function columnId(name: string, taken: Pick<WorkflowColumn, 'id'>[]): string {
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const base =
    words.map((w, i) => (i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())).join('') ||
    'column';
  const free = (id: string) => !taken.some((c) => c.id.toLowerCase() === id.toLowerCase());
  let id = base;
  for (let n = 2; !free(id); n++) id = `${base}${n}`;
  return id;
}

/** The column right after this one on the board, shown ones only; null for the last. */
export function nextColumn(project: HasWorkflow, status: TaskStatus): TaskStatus | null {
  const columns = shownColumns(project, status);
  const at = columns.findIndex((c) => c.id === status);
  return at === -1 ? null : (columns[at + 1]?.id ?? null);
}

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
 * The rule of the board, as the backend keeps it (`tasks::staff`): a task in the column work starts in (in progress by
 * default) always has someone on it. One with no one gets `you`; whoever is on it stays.
 */
export function staffed<T extends Pick<Task, 'status' | 'assignees'>>(project: HasWorkflow, task: T): T {
  return task.status === startColumn(project) && !task.assignees?.length ? { ...task, assignees: ['you'] } : task;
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
    properties: task.properties ?? {},
    sprintId: task.sprintId ?? null,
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

/**
 * The tasks' sizes with their sub-tasks', in points; null when none has one. `own` counts each task's own size only,
 * for a board whose sub-tasks are cards of their own (and count for themselves).
 */
export function pointsTotal(tasks: Task[], all: Task[], own = false): number | null {
  const pointsOfTask = (t: Task): number | null => {
    if (!own) return sizeOf(all, t).points;
    return t.size ? pointsOf(t.size) : null;
  };
  const totals = tasks.map(pointsOfTask).filter((n): n is number => n !== null);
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
export function wipLimit(project: Pick<Project, 'settings'>, status: TaskStatus): number | null {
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
    any(filter.dues, (d) => dueIs(project, task, d)) &&
    any(filter.tags, (t) => (t === 'none' ? !task.tags?.length : Boolean(task.tags?.includes(t)))) &&
    any(filter.members, (m) => (m === 'none' ? people().length === 0 : people().includes(m))) &&
    propertiesMatch(project, task, filter.properties) &&
    // A board whose sprints are off shows every task, whatever its saved view says of them.
    (!project.sprints?.enabled || any(filter.sprints, (s) => inSprint(project, task, s)))
  );
}

/** Whether a task is in a sprint: its id, `current` for the one under way, `none` for no sprint. */
function inSprint(project: Project, task: Task, sprint: string): boolean {
  if (sprint === 'none') return !task.sprintId;
  const id = sprint === 'current' ? project.sprints?.list.find((s) => s.state === 'active')?.id : sprint;
  return Boolean(id) && task.sprintId === id;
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
function dueIs(project: HasWorkflow, task: Task, when: 'overdue' | 'week' | 'none'): boolean {
  if (when === 'none') return !task.due;
  if (!task.due) return false;
  if (when === 'overdue') return task.due < today() && !isDone(project, task.status);
  return task.due >= today() && task.due <= today(7);
}

/** A due date, short: Today, Tomorrow, or 12 Dec; late when past and not done. */
export function dueLabel(task: Task, project?: HasWorkflow): { text: string; late: boolean } | null {
  if (!task.due) return null;
  const late = task.due < today() && !isDone(project, task.status);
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
    filter.sprints,
    filter.parents,
  ].reduce((n, list) => n + (list?.length ? 1 : 0), (filter.archived ? 1 : 0) + propertyFilterCount(filter.properties));
}

/** Started or in review: the work under way, from in progress to waiting for merge on the default board. */
export function isStarted(project: HasWorkflow, status: TaskStatus): boolean {
  const category = categoryOf(project, status);
  return category === 'started' || category === 'review';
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
export function progress(tasks: Task[], id: string, project?: HasWorkflow): { done: number; total: number } {
  const subs = subTasks(tasks, id);
  return { done: subs.filter((t) => isDone(project, t.status)).length, total: subs.length };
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
  project?: HasWorkflow,
): { done: number; total: number; label: string } | null {
  const subs = parts.subTasks ? progress(tasks, task.id, project) : { done: 0, total: 0 };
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
