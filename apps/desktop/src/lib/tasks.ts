import type { Service, Task, TaskPriority, TaskStatus } from './api';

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
