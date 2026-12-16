import type { PageField, PageFilter, ProfileBlock, Project, Task } from './api';
import { PRIORITIES, SIZES, TASK_TYPES, columnsOf, matches, pointsOf, shownServices, typeOf } from './tasks';

/** A project's board columns as a list of options (its own columns, or the default eight). */
const statusOptions = (project: Project) => columnsOf(project).map((c) => ({ id: c.id, label: c.name }));

/**
 * A project's pages (`pages.rs`): the Overview's tabs after the overview, dashboards of blocks whose task blocks read
 * the project's board. What they compute lives here, free of React.
 */

const DAY = 86_400_000;

/** What a chart can group the tasks by, as its settings list them. */
export const PAGE_FIELDS: { id: PageField; label: string }[] = [
  { id: 'status', label: 'Status' },
  { id: 'type', label: 'Type' },
  { id: 'priority', label: 'Priority' },
  { id: 'service', label: 'Service' },
  { id: 'tag', label: 'Tag' },
  { id: 'member', label: 'Assignee' },
  { id: 'size', label: 'Size' },
  { id: 'version', label: 'Version' },
  { id: 'doneWeek', label: 'Week done' },
];

/** When the task was last moved to done, from its activity; `null` when not done or not recorded. */
export function doneAt(task: Task): number | null {
  if (task.status !== 'done') return null;
  return (task.activity ?? []).filter((a) => a.action === 'status' && a.to === 'done').at(-1)?.at ?? null;
}

/** Does the task pass a page's filter: the board's, and done in the last `doneWithin` days. */
export function pageMatches(project: Project, task: Task, filter: PageFilter | null | undefined, now = Date.now()) {
  const { doneWithin, ...board } = filter ?? {};
  if (!matches(project, task, board)) return false;
  if (doneWithin) {
    const at = doneAt(task);
    if (at === null || at < now - doneWithin * DAY) return false;
  }
  return true;
}

/** The tasks of the project a block shows. */
export function pageTasks(project: Project, filter: PageFilter | null | undefined, now = Date.now()): Task[] {
  return project.tasks.filter((t) => pageMatches(project, t, filter, now));
}

/** What a set of tasks adds up to: how many, or their points (each task's own size). */
export function measureOf(tasks: Task[], measure: ProfileBlock['measure']): number {
  return measure === 'points' ? tasks.reduce((n, t) => n + pointsOf(t.size), 0) : tasks.length;
}

const statusRank = (task: Task) => {
  // Started work first, then what is ready, the backlog and drafts, what is done last.
  const order = ['inProgress', 'inTesting', 'inReview', 'waitingForMerge', 'todo', 'backlog', 'draft', 'done'];
  return order.indexOf(task.status);
};
const priorityRank = (task: Task) => {
  const at = PRIORITIES.findIndex((p) => p.id === task.priority);
  return at === -1 ? PRIORITIES.length : at;
};

/** A list's order: started first, then by priority, then the newest; what is done, the most recently done first. */
export function sortForList(tasks: Task[]): Task[] {
  return [...tasks].sort(
    (a, b) =>
      statusRank(a) - statusRank(b) ||
      (doneAt(b) ?? 0) - (doneAt(a) ?? 0) ||
      priorityRank(a) - priorityRank(b) ||
      (b.number ?? 0) - (a.number ?? 0),
  );
}

/** One bar or slice of a chart. */
export type Slice = { key: string; label: string; value: number };

/** Monday of the week of `at`, local time, as `YYYY-MM-DD`. */
export function weekOf(at: number): string {
  const d = new Date(at);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const weekLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

/**
 * The tasks grouped by `field`, each group's tasks or points: in the field's own order for status, type, priority and
 * size, the largest first for the others; a task with several tags, services or assignees counts in each. `doneWeek`
 * is the last `weeks` weeks, oldest first, empty weeks included.
 */
export function groupTasks(
  project: Project,
  tasks: Task[],
  field: PageField,
  measure: ProfileBlock['measure'],
  nameOf: (id: string) => string,
  { now = Date.now(), weeks = 8 }: { now?: number; weeks?: number } = {},
): Slice[] {
  const groups = new Map<string, Task[]>();
  const add = (key: string, task: Task) => groups.set(key, [...(groups.get(key) ?? []), task]);
  for (const task of tasks) {
    const keys = keysOf(task, field);
    if (keys.length === 0) add('none', task);
    for (const key of keys) add(key, task);
  }
  const slice = (key: string, label: string): Slice => ({
    key,
    label,
    value: measureOf(groups.get(key) ?? [], measure),
  });
  const fixed = (list: { id: string; label: string }[]) => {
    const known = list.filter((o) => groups.has(o.id)).map((o) => slice(o.id, o.label));
    return groups.has('none') ? [...known, slice('none', 'None')] : known;
  };
  switch (field) {
    case 'status':
      return fixed(statusOptions(project));
    case 'type':
      return fixed(TASK_TYPES);
    case 'priority':
      return fixed(PRIORITIES);
    case 'size':
      return fixed(SIZES);
    case 'doneWeek': {
      const list: Slice[] = [];
      for (let i = weeks - 1; i >= 0; i--) {
        const key = weekOf(now - i * 7 * DAY);
        list.push(slice(key, weekLabel.format(new Date(`${key}T12:00:00`))));
      }
      return list;
    }
    default: {
      const label = (key: string) => {
        if (key === 'none') return field === 'member' ? 'No one' : 'None';
        if (field === 'service') return project.services.find((s) => s.id === key)?.name ?? key;
        if (field === 'member') return nameOf(key);
        return key;
      };
      return [...groups.keys()].map((k) => slice(k, label(k))).sort((a, b) => b.value - a.value);
    }
  }
}

function keysOf(task: Task, field: PageField): string[] {
  switch (field) {
    case 'status':
      return [task.status];
    case 'type':
      return [typeOf(task)];
    case 'priority':
      return task.priority ? [task.priority] : [];
    case 'size':
      return task.size ? [task.size] : [];
    case 'version':
      return task.version ? [task.version] : [];
    case 'service':
      return task.serviceIds;
    case 'tag':
      return task.tags ?? [];
    case 'member':
      return task.assignees ?? [];
    case 'doneWeek': {
      const at = doneAt(task);
      return at === null ? [] : [weekOf(at)];
    }
  }
}

/** The five largest slices and the rest folded into "Other", for a donut that stays readable. */
export function foldSlices(slices: Slice[], keep = 5): Slice[] {
  const shown = slices.filter((s) => s.value > 0);
  if (shown.length <= keep) return shown;
  const sorted = [...shown].sort((a, b) => b.value - a.value);
  const rest = sorted.slice(keep - 1).reduce((n, s) => n + s.value, 0);
  return [...sorted.slice(0, keep - 1), { key: 'other', label: 'Other', value: rest }];
}

/** How a filter reads in a tile's corner: `Todo · Bug · 14 days`. */
export function filterSummary(project: Project, filter: PageFilter | null | undefined): string {
  if (!filter) return 'All tasks';
  const parts: string[] = [];
  const named = (ids: string[] | undefined, list: { id: string; label: string }[]) =>
    (ids ?? []).map((id) => list.find((x) => x.id === id)?.label ?? (id === 'none' ? 'None' : id));
  const statuses = filter.statuses ?? [];
  const open: readonly string[] = ['todo', 'inProgress', 'inTesting', 'inReview', 'waitingForMerge'];
  if (statuses.length === open.length && statuses.every((s) => open.includes(s))) parts.push('Open');
  else parts.push(...named(statuses, statusOptions(project)));
  parts.push(...named(filter.types, TASK_TYPES), ...named(filter.priorities, PRIORITIES));
  parts.push(
    ...(filter.services ?? []).map((id) => shownServices(project.services).find((s) => s.id === id)?.name ?? id),
  );
  parts.push(...(filter.tags ?? []).map((t) => `#${t}`));
  parts.push(...(filter.versions ?? []).map((v) => (v === 'none' ? 'No version' : v)));
  if (filter.members?.length) parts.push(filter.members.length === 1 ? '1 person' : `${filter.members.length} people`);
  if (filter.dues?.includes('overdue')) parts.push('Overdue');
  if (filter.doneWithin) parts.push(`${filter.doneWithin} days`);
  return parts.length ? parts.join(' · ') : 'All tasks';
}
