import { type Project, type TaskStatus, type WorkflowColumn, api } from './api';
import { optimistic } from './optimistic';
import { columnId, columnsOf } from './tasks';

/** Opens the open project's settings, where its columns are edited (App listens). */
export const OPEN_PROJECT_SETTINGS = 'ava:open-project-settings';

/**
 * Saves the board's columns. The tasks of a column that goes move to `moves[id]`, else to the first column of the same
 * category. The board follows through `project-changed`. Resolves to whether it was saved.
 */
export function saveWorkflow(
  project: Pick<Project, 'id'>,
  columns: WorkflowColumn[],
  moves: Record<string, string> = {},
): Promise<boolean> {
  return optimistic({
    call: () => api.setWorkflow(project.id, columns, moves),
    error: 'Couldn’t change the columns',
    id: `workflow:${project.id}`,
  });
}

/** The columns with one changed. */
export function withColumn(
  project: Pick<Project, 'workflow'>,
  id: TaskStatus,
  change: Partial<WorkflowColumn>,
): WorkflowColumn[] {
  return columnsOf(project).map((c) => (c.id === id ? { ...c, ...change } : c));
}

/**
 * The columns with one moved a step left or right; on the board, among the shown ones (`skipHidden`: a hidden column
 * between stays where it is). Null at an end.
 */
export function shifted(
  project: Pick<Project, 'workflow'>,
  id: TaskStatus,
  by: -1 | 1,
  skipHidden = true,
): WorkflowColumn[] | null {
  const all = [...columnsOf(project)];
  const at = all.findIndex((c) => c.id === id);
  if (at === -1) return null;
  let to = at + by;
  while (skipHidden && all[to]?.hidden) to += by;
  const other = all[to];
  const self = all[at];
  if (!other || !self) return null;
  all[to] = self;
  all[at] = other;
  return all;
}

/** A new column after `after` (at the end when null), of its category, with a name no other column has. */
export function added(
  project: Pick<Project, 'workflow'>,
  after: TaskStatus | null,
  name = 'New column',
): { columns: WorkflowColumn[]; id: string } {
  const all = [...columnsOf(project)];
  const at = after === null ? all.length - 1 : all.findIndex((c) => c.id === after);
  const like = all[at] ?? all[all.length - 1];
  let unique = name;
  for (let n = 2; all.some((c) => c.name.toLowerCase() === unique.toLowerCase()); n++) unique = `${name} ${n}`;
  const column: WorkflowColumn = { id: columnId(unique, all), name: unique, category: like?.category ?? 'todo' };
  all.splice(at + 1, 0, column);
  return { columns: all, id: column.id };
}
