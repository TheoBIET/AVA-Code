import type { Project, SubTaskMode, Task, TaskFilter } from './api';
import { isDone, keyOf, matches } from './tasks';

/** How a view can show sub-tasks, in the order its menu gives them. */
export const SUB_TASK_MODES: { id: SubTaskMode; label: string; detail: string }[] = [
  { id: 'hidden', label: 'Hidden', detail: 'In their parent only' },
  { id: 'cards', label: 'As their own cards', detail: 'In their column, with their parent’s name' },
  { id: 'nested', label: 'Nested under their parent', detail: 'In the parent’s card, done of all' },
];

/** A saved value as a mode: anything else is hidden, as before views had one. */
export function subTaskModeOf(value: unknown): SubTaskMode {
  return value === 'cards' || value === 'nested' ? value : 'hidden';
}

/** The parents the board is focused on: their sub-tasks show in place of the board's own tasks. */
export const focusOf = (filter: TaskFilter): string[] => filter.parents ?? [];

/**
 * What the board and the list show, for a filter and a way of showing sub-tasks:
 * - `tasks`: the cards (the list's top rows), in the board's order. Without a focus, the tasks without a parent; with
 *   one, the focused parents' direct sub-tasks. As `cards`, their sub-tasks at every depth come too, each a card of
 *   its own. The filter applies to every one of them.
 * - `subsOf`: what shows under a card or a row. Nested, its direct sub-tasks that pass the filter (and a task that
 *   does not pass shows still when one of them does); hidden, all of them, folded (the list's way before modes);
 *   as cards, none, as they are cards already.
 */
export function boardTasks(
  project: Project,
  filter: TaskFilter,
  mode: SubTaskMode,
): { tasks: Task[]; subsOf: (id: string) => Task[] } {
  const all = project.tasks;
  const children = new Map<string, Task[]>();
  for (const task of all) {
    if (task.parentId === null) continue;
    const list = children.get(task.parentId);
    if (list) list.push(task);
    else children.set(task.parentId, [task]);
  }
  const focus = new Set(focusOf(filter));
  const top = (task: Task) =>
    focus.size > 0 ? task.parentId !== null && focus.has(task.parentId) : task.parentId === null;
  const passes = (task: Task) => matches(project, task, filter);

  if (mode === 'cards') {
    const shown = new Set(all.filter(top).map((t) => t.id));
    const queue = [...shown];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      for (const sub of children.get(id) ?? []) {
        if (shown.has(sub.id)) continue;
        shown.add(sub.id);
        queue.push(sub.id);
      }
    }
    return { tasks: all.filter((t) => shown.has(t.id) && passes(t)), subsOf: () => [] };
  }
  if (mode === 'nested') {
    const subsOf = (id: string) => (children.get(id) ?? []).filter(passes);
    return { tasks: all.filter((t) => top(t) && (passes(t) || subsOf(t.id).length > 0)), subsOf };
  }
  return { tasks: all.filter((t) => top(t) && passes(t)), subsOf: (id) => children.get(id) ?? [] };
}

/** The tasks that can be focused on: those with sub-tasks, not archived, open ones first. */
export function parentsOf(project: Project): Task[] {
  const parents = new Set(project.tasks.flatMap((t) => (t.parentId === null || t.archived ? [] : [t.parentId])));
  const found = project.tasks.filter((t) => parents.has(t.id) && !t.archived);
  return [...found.filter((t) => !isDone(project, t.status)), ...found.filter((t) => isDone(project, t.status))];
}

/** A task in a few words, for a menu or a chip: `STO-12 Title`, the title cut at `max` characters. */
export function taskName(project: Project, task: Task, max = 48): string {
  const title = task.title.length > max ? `${task.title.slice(0, max - 1).trimEnd()}…` : task.title;
  return task.number ? `${keyOf(project, task)} ${title}` : title;
}

/**
 * Whether a card says which parent it is under: a sub-task does, unless the board is focused on that one parent alone
 * (its chip says it already).
 */
export function showsParent(task: Task, focus: string[]): boolean {
  return task.parentId !== null && !(focus.length === 1 && focus[0] === task.parentId);
}
