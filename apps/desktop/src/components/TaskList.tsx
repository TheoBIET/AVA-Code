import {
  Archive,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleDot,
  GitBranch,
  GitPullRequest,
  Plus,
  Settings2,
  Shapes,
  SignalHigh,
  Tag,
  Timer,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { type CSSProperties, type MouseEvent, type ReactNode, useState } from 'react';

import type { NewTask, Project, Task, TaskFields, TaskGroupBy } from '@/lib/api';
import { useClaim, useReadOnly } from '@/lib/shared';
import {
  ESTIMATES,
  PRIORITIES,
  STATUSES,
  TASK_TYPES,
  checklist,
  dueLabel,
  estimateOf,
  estimateTotal,
  formatDuration,
  keyOf,
  progress,
  servicesOf,
  shownServices,
  subTasks,
  taskFields,
  typeOf,
  versionsOf,
} from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';

import {
  type Assignee,
  AssigneeAvatar,
  AvatarStack,
  assigneeItems,
  useAssigneeOf,
  useEveryone,
  useTaskAssignees,
} from './Assignees';
import { GitHubMark } from './GitHubMark';
import { useOverlay } from './Overlay';
import { PriorityIcon } from './PriorityIcon';
import { StatusIcon, statusColor } from './StatusIcon';
import { TagChip, tagsOf } from './TaskActivity';
import { ClaimChip, NewTaskInput } from './TaskBoard';
import { AgentsPill, useCardDisplay } from './TaskCardParts';
import { TaskTypeIcon } from './TaskTypeIcon';

type Props = {
  project: Project;
  actions: ProjectActions;
  /** The board tasks that pass the filters. */
  tasks: Task[];
  groupBy: TaskGroupBy;
  onOpen: (id: string) => void;
};

export type Group = {
  id: string;
  label: string;
  icon: ReactNode;
  tasks: Task[];
  /** What a task added to the group gets. */
  add: Omit<NewTask, 'title'>;
  /** What a task dropped in the group takes on, for the fields the grouping reads. */
  set?: Partial<TaskFields>;
};

type ColumnId =
  | 'priority'
  | 'estimate'
  | 'version'
  | 'checklist'
  | 'service'
  | 'tags'
  | 'assignees'
  | 'links'
  | 'subTasks'
  | 'due';
type SortId = 'name' | ColumnId;
type Sort = { by: SortId; desc: boolean } | null;

/** What a column's cell and its sort read: the task, and what the list knows around it. */
type Row = { project: Project; task: Task; people: Assignee[] };

const PRIORITY_RANK = (task: Task) => {
  const at = PRIORITIES.findIndex((p) => p.id === task.priority);
  return at < 0 ? PRIORITIES.length : at;
};

/** The list's columns after the name, in order: their width and what sorting by them compares. */
const COLUMN_DEFS: { id: ColumnId; label: string; width: string; key: (row: Row) => string | number | null }[] = [
  {
    id: 'priority',
    label: 'Priority',
    width: '104px',
    key: ({ task }) => (task.priority ? PRIORITY_RANK(task) : null),
  },
  {
    id: 'estimate',
    label: 'Estimate',
    width: '80px',
    key: ({ project, task }) => estimateOf(project.tasks, task).total || null,
  },
  { id: 'version', label: 'Version', width: '88px', key: ({ task }) => task.version },
  {
    id: 'checklist',
    label: 'Checklist',
    width: '72px',
    key: ({ task }) => {
      const { done, total } = checklist(task.description);
      return total ? done / total : null;
    },
  },
  {
    id: 'service',
    label: 'Service',
    width: '144px',
    key: ({ project, task }) => servicesOf(project, task)[0]?.name.toLowerCase() ?? null,
  },
  { id: 'tags', label: 'Tags', width: '148px', key: ({ task }) => task.tags?.[0]?.toLowerCase() ?? null },
  {
    id: 'assignees',
    label: 'Assignees',
    width: '92px',
    key: ({ people }) => people[0]?.name.toLowerCase() ?? null,
  },
  {
    id: 'links',
    label: 'Links',
    width: '56px',
    key: ({ task }) => Number(Boolean(task.issue)) + Number(Boolean(task.pullRequest)) || null,
  },
  {
    id: 'subTasks',
    label: 'Sub-tasks',
    width: '72px',
    key: ({ project, task }) => progress(project.tasks, task.id).total || null,
  },
  { id: 'due', label: 'Due', width: '80px', key: ({ task }) => task.due ?? null },
];

const COLUMNS_KEY = 'taskList.columns';
const SORT_KEY = 'taskList.sort';
const ALL_COLUMNS = COLUMN_DEFS.map((c) => c.id);

function loadColumns(): ColumnId[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? 'null');
    if (Array.isArray(saved)) return ALL_COLUMNS.filter((id) => saved.includes(id));
  } catch {
    // The defaults.
  }
  return ALL_COLUMNS;
}

function loadSort(): Sort {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SORT_KEY) ?? 'null');
    if (saved && typeof saved === 'object' && 'by' in saved && 'desc' in saved) {
      const by = (['name', ...ALL_COLUMNS] as const).find((id) => id === saved.by);
      if (by) return { by, desc: saved.desc === true };
    }
  } catch {
    // Unsorted.
  }
  return null;
}

/** The grid of a row: the name, then the shown columns. */
const gridOf = (columns: ColumnId[]): CSSProperties => ({
  gridTemplateColumns: ['minmax(220px,1fr)', ...columns.map((id) => COLUMN_DEFS.find((c) => c.id === id)?.width)].join(
    ' ',
  ),
});

/** Sorts tasks by a column; empty values go last either way, the board's order breaks ties. */
function sortTasks(tasks: Task[], sort: Sort, rowOf: (task: Task) => Row): Task[] {
  if (!sort) return tasks;
  const key =
    sort.by === 'name'
      ? (row: Row) => row.task.title.toLowerCase()
      : (COLUMN_DEFS.find((c) => c.id === sort.by)?.key ?? (() => null));
  const keyed = tasks.map((task, i) => ({ task, i, k: key(rowOf(task)) }));
  keyed.sort((a, b) => {
    if (a.k === null && b.k === null) return a.i - b.i;
    if (a.k === null) return 1;
    if (b.k === null) return -1;
    const order =
      typeof a.k === 'number' && typeof b.k === 'number'
        ? a.k - b.k
        : String(a.k).localeCompare(String(b.k), undefined, { numeric: true });
    return (sort.desc ? -order : order) || a.i - b.i;
  });
  return keyed.map((k) => k.task);
}

/** The tasks as rows, ClickUp-like: in collapsible groups, sub-tasks folded under their task. */
export function TaskList({ project, actions, tasks, groupBy, onOpen }: Props) {
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<string | null>(null);
  const toggle = (id: string) =>
    setFolded((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const nameOf = useAssigneeOf(project);
  const groups = groupsOf(project, tasks, groupBy, nameOf);
  // Tasks ticked for a change to all of them at once.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const select = (id: string) =>
    setSelected((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const picked = project.tasks.filter((t) => selected.has(t.id));
  const readOnly = useReadOnly();
  const { openMenu } = useOverlay();
  const [columns, setColumns] = useState<ColumnId[]>(loadColumns);
  const [sort, setSort] = useState<Sort>(loadSort);
  const showColumn = (id: ColumnId, on: boolean) =>
    setColumns((list) => {
      const next = ALL_COLUMNS.filter((c) => (c === id ? on : list.includes(c)));
      localStorage.setItem(COLUMNS_KEY, JSON.stringify(next));
      return next;
    });
  // Ascending, descending, then the board's order.
  const sortBy = (by: SortId) =>
    setSort((now) => {
      let next: Sort = { by, desc: false };
      if (now?.by === by) next = now.desc ? null : { by, desc: true };
      localStorage.setItem(SORT_KEY, JSON.stringify(next));
      return next;
    });
  const rowOf = (task: Task): Row => ({
    project,
    task,
    people: (task.assignees ?? []).flatMap((id) => nameOf(id) ?? []),
  });
  const order = (list: Task[]) => sortTasks(list, sort, rowOf);
  const columnsMenu = (e: MouseEvent) => {
    e.preventDefault();
    openMenu(
      e,
      COLUMN_DEFS.map((c) => ({
        label: c.label,
        checked: columns.includes(c.id),
        onSelect: () => showColumn(c.id, !columns.includes(c.id)),
      })),
    );
  };
  const grid = gridOf(columns);
  const header = (by: SortId, label: string) => {
    const active = sort?.by === by;
    let ariaSort: 'ascending' | 'descending' | 'none' = 'none';
    if (active) ariaSort = sort.desc ? 'descending' : 'ascending';
    return (
      <span key={by} role="columnheader" aria-sort={ariaSort}>
        <button
          type="button"
          onClick={() => sortBy(by)}
          className={`-ml-1 flex h-6 items-center gap-1 rounded px-1 hover:bg-hover hover:text-foreground ${active ? 'text-foreground' : ''}`}
        >
          {label}
          {active && (sort.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
        </button>
      </span>
    );
  };

  return (
    <div className="@container relative flex min-h-0 flex-1 flex-col overflow-auto px-4 pt-2 pb-6">
      {groups.map((group) => {
        const closed = folded.has(group.id);
        return (
          <section key={group.id} aria-label={group.label} className="mt-3 flex flex-col">
            <header className="group/header flex h-9 items-center gap-2">
              <button
                type="button"
                aria-label={closed ? `Show ${group.label}` : `Hide ${group.label}`}
                onClick={() => toggle(group.id)}
                className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
              >
                {closed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
              </button>
              <span className="flex items-center gap-2 rounded-md bg-hover px-2 py-1 text-[13px] font-medium">
                {group.icon}
                {group.label}
              </span>
              <span className="text-[13px] text-muted tabular-nums">{group.tasks.length}</span>
              {estimateTotal(group.tasks, project.tasks) !== null && (
                <span className="text-[13px] text-muted tabular-nums">
                  · {formatDuration(estimateTotal(group.tasks, project.tasks) ?? 0)}
                </span>
              )}
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => setAdding(group.id)}
                  className="flex h-7 items-center gap-1 rounded px-2 text-[13px] text-muted opacity-0 group-hover/header:opacity-100 hover:bg-hover hover:text-foreground focus-visible:opacity-100"
                >
                  <Plus className="size-3.5" /> Add task
                </button>
              )}
            </header>
            {!closed && (
              <div role="table" aria-label={group.label} className="flex flex-col">
                {group.tasks.length > 0 && (
                  <div
                    role="row"
                    onContextMenu={columnsMenu}
                    style={grid}
                    className="group/columns relative grid h-8 items-center gap-3 border-b border-border pr-8 pl-8 text-xs text-faint"
                  >
                    {header('name', 'Name')}
                    {columns.map((id) => header(id, COLUMN_DEFS.find((c) => c.id === id)?.label ?? id))}
                    <button
                      type="button"
                      aria-label="Choose the columns"
                      title="Choose the columns"
                      onClick={columnsMenu}
                      className="absolute right-1 grid size-6 place-items-center rounded text-faint opacity-0 group-hover/columns:opacity-100 hover:bg-hover hover:text-foreground focus-visible:opacity-100"
                    >
                      <Settings2 className="size-3.5" />
                    </button>
                  </div>
                )}
                {order(group.tasks).map((task) => (
                  <Rows
                    key={task.id}
                    columns={columns}
                    order={order}
                    project={project}
                    actions={actions}
                    task={task}
                    depth={0}
                    onOpen={onOpen}
                    selected={selected}
                    onSelect={select}
                  />
                ))}
                {adding === group.id && !readOnly && (
                  <div className="py-1.5 pl-8">
                    <NewTaskInput
                      onSubmit={(title) => actions.createTask(project.id, { title, ...group.add })}
                      onDone={() => setAdding(null)}
                    />
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}
      {groups.length === 0 && <p className="py-16 text-center text-muted">No task matches these filters.</p>}
      {picked.length > 0 && !readOnly && (
        <BulkBar project={project} actions={actions} tasks={picked} onDone={() => setSelected(new Set())} />
      )}
    </div>
  );
}

/** What to do to the ticked tasks: their status, priority, version, or delete them. */
export function BulkBar({
  project,
  actions,
  tasks,
  onDone,
}: {
  project: Project;
  actions: ProjectActions;
  tasks: Task[];
  onDone: () => void;
}) {
  const { openMenu, confirm } = useOverlay();
  const all = async (changes: Partial<Task>) => {
    for (const task of tasks) await actions.updateTask(project.id, task.id, { ...taskFields(task), ...changes });
  };
  const versions = versionsOf(project.tasks);
  const everyone = useEveryone(project);
  const button =
    'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground';
  return (
    <div className="sticky bottom-2 z-10 mx-auto mt-4 flex animate-pop items-center gap-1 rounded-lg border border-border-strong bg-panel p-1 pl-3 shadow-[0_8px_24px_rgb(0_0_0/0.25)]">
      <span className="pr-2 text-[13px] tabular-nums">{tasks.length} selected</span>
      <button
        type="button"
        className={button}
        onClick={(e) =>
          openMenu(
            e,
            STATUSES.map((s) => ({ label: s.label, onSelect: () => void all({ status: s.id }) })),
          )
        }
      >
        <CircleDashed className="size-3.5" /> Status
      </button>
      <button
        type="button"
        className={button}
        onClick={(e) =>
          openMenu(e, [
            ...PRIORITIES.map((p) => ({ label: p.label, onSelect: () => void all({ priority: p.id }) })),
            'separator',
            { label: 'No priority', onSelect: () => void all({ priority: null }) },
          ])
        }
      >
        <SignalHigh className="size-3.5" /> Priority
      </button>
      <button
        type="button"
        className={button}
        onClick={(e) =>
          openMenu(e, [
            ...ESTIMATES.map((n) => ({
              label: formatDuration(n),
              onSelect: () => void all({ estimateMinutes: n }),
            })),
            'separator',
            { label: 'No estimate', onSelect: () => void all({ estimateMinutes: null }) },
          ])
        }
      >
        <Timer className="size-3.5" /> Estimate
      </button>
      <button
        type="button"
        className={button}
        onClick={(e) =>
          openMenu(
            e,
            TASK_TYPES.map((t) => ({
              label: t.label,
              mark: <TaskTypeIcon type={t.id} />,
              onSelect: () => void all({ type: t.id }),
            })),
          )
        }
      >
        <Shapes className="size-3.5" /> Type
      </button>
      <button
        type="button"
        className={button}
        onClick={(e) =>
          openMenu(e, [
            ...assigneeItems({
              everyone,
              committers: [],
              isOn: (id) => tasks.every((t) => t.assignees?.includes(id)),
              onToggle: (id) =>
                void (async () => {
                  const off = tasks.every((t) => t.assignees?.includes(id));
                  for (const task of tasks) {
                    const ids = task.assignees ?? [];
                    const assignees = off ? ids.filter((a) => a !== id) : [...new Set([...ids, id])];
                    await actions.updateTask(project.id, task.id, { ...taskFields(task), assignees });
                  }
                })(),
            }),
            'separator',
            { label: 'No one', onSelect: () => void all({ assignees: [] }) },
          ])
        }
      >
        <User className="size-3.5" /> Assignees
      </button>
      <button
        type="button"
        className={button}
        onClick={(e) =>
          openMenu(e, [
            ...versions.map((v) => ({ label: v, onSelect: () => void all({ version: v }) })),
            ...(versions.length ? ['separator' as const] : []),
            { label: 'No version', onSelect: () => void all({ version: null }) },
          ])
        }
      >
        <Tag className="size-3.5" /> Version
      </button>
      <button
        type="button"
        className={button}
        onClick={() => {
          const archived = !tasks.every((t) => t.archived);
          void all({ archived }).then(onDone);
        }}
      >
        <Archive className="size-3.5" /> {tasks.every((t) => t.archived) ? 'Restore' : 'Archive'}
      </button>
      <button
        type="button"
        className={`${button} hover:text-danger`}
        onClick={() =>
          void confirm({
            title: `Delete ${tasks.length === 1 ? `“${tasks[0]?.title ?? ''}”` : `${tasks.length} tasks`}?`,
            body: 'Their sub-tasks go with them. This cannot be undone.',
            confirmLabel: tasks.length === 1 ? 'Delete task' : 'Delete tasks',
            danger: true,
          }).then(async (ok) => {
            if (!ok) return;
            for (const task of tasks) await actions.deleteTask(project.id, task.id);
            onDone();
          })
        }
      >
        <Trash2 className="size-3.5" /> Delete
      </button>
      <button
        type="button"
        aria-label="Clear the selection"
        onClick={onDone}
        className="grid size-7 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** A task's row, and its sub-tasks' when unfolded. */
function Rows({
  columns,
  order,
  project,
  actions,
  task,
  depth,
  onOpen,
  selected,
  onSelect,
}: {
  columns: ColumnId[];
  order: (tasks: Task[]) => Task[];
  project: Project;
  actions: ProjectActions;
  task: Task;
  depth: number;
  onOpen: (id: string) => void;
  selected: Set<string>;
  onSelect: (id: string) => void;
}) {
  const ticked = selected.has(task.id);
  const readOnly = useReadOnly();
  const claim = useClaim(task.id);
  const agents = useCardDisplay().agentsOf(task.id);
  const [open, setOpen] = useState(false);
  const { openMenu, openMenuAt, confirm } = useOverlay();
  const subs = order(subTasks(project.tasks, task.id));
  const people = useTaskAssignees(project, task);
  const everyone = useEveryone(project);
  const { done, total } = progress(project.tasks, task.id);
  const estimate = estimateOf(project.tasks, task);
  const due = dueLabel(task);
  const list = checklist(task.description);
  const services = servicesOf(project, task);
  const service = services[0];
  const save = (changes: Partial<Task>) =>
    void actions.updateTask(project.id, task.id, { ...taskFields(task), ...changes });
  const rowItems = () => [
    { label: 'Open', onSelect: () => onOpen(task.id) },
    ...(!readOnly
      ? [
          'separator' as const,
          {
            label: 'Move to status',
            submenu: STATUSES.map((s) => ({
              label: s.label,
              checked: task.status === s.id,
              onSelect: () => save({ status: s.id }),
            })),
          },
          {
            label: 'Assign',
            submenu: assigneeItems({
              everyone,
              committers: [],
              isOn: (id) => (task.assignees ?? []).includes(id),
              onToggle: (id) =>
                save({
                  assignees: (task.assignees ?? []).includes(id)
                    ? (task.assignees ?? []).filter((a) => a !== id)
                    : [...(task.assignees ?? []), id],
                }),
            }),
          },
          {
            label: 'Type',
            submenu: TASK_TYPES.map((t) => ({
              label: t.label,
              checked: typeOf(task) === t.id,
              onSelect: () => save({ type: t.id }),
            })),
          },
          {
            label: 'Priority',
            submenu: [
              { label: 'No priority', checked: task.priority === null, onSelect: () => save({ priority: null }) },
              ...PRIORITIES.map((p) => ({
                label: p.label,
                checked: task.priority === p.id,
                onSelect: () => save({ priority: p.id }),
              })),
            ],
          },
        ]
      : []),
    'separator' as const,
    { label: 'Copy key', onSelect: () => void navigator.clipboard.writeText(keyOf(project, task)) },
    { label: 'Copy title', onSelect: () => void navigator.clipboard.writeText(task.title) },
    ...(!readOnly
      ? [
          'separator' as const,
          { label: task.archived ? 'Restore' : 'Archive', onSelect: () => save({ archived: !task.archived }) },
          {
            label: 'Delete task…',
            danger: true,
            onSelect: () =>
              void (async () => {
                const ok = await confirm({
                  title: `Delete “${task.title}”?`,
                  body: subs.length
                    ? `Its ${subs.length} sub-task${subs.length === 1 ? '' : 's'} go with it. This cannot be undone.`
                    : 'This cannot be undone.',
                  confirmLabel: 'Delete task',
                  danger: true,
                });
                if (ok) await actions.deleteTask(project.id, task.id);
              })(),
          },
        ]
      : []),
  ];
  const statusMenu = (e: MouseEvent) => {
    if (readOnly) return; // The row opens the task instead.
    e.stopPropagation();
    openMenu(
      e,
      STATUSES.map((s) => ({ label: s.label, checked: task.status === s.id, onSelect: () => save({ status: s.id }) })),
    );
  };
  const priorityMenu = (e: MouseEvent) => {
    if (readOnly) return; // The row opens the task instead.
    e.stopPropagation();
    openMenu(e, [
      { label: 'No priority', checked: task.priority === null, onSelect: () => save({ priority: null }) },
      ...PRIORITIES.map((p) => ({
        label: p.label,
        checked: task.priority === p.id,
        onSelect: () => save({ priority: p.id }),
      })),
    ]);
  };

  const cells: Record<ColumnId, ReactNode> = {
    priority: (
      <span key="priority" role="cell">
        <button
          type="button"
          onClick={priorityMenu}
          className="flex h-7 items-center gap-1.5 rounded px-1.5 text-muted hover:bg-active hover:text-foreground"
        >
          <PriorityIcon priority={task.priority} />
          {PRIORITIES.find((p) => p.id === task.priority)?.label ?? <span className="text-faint">—</span>}
        </button>
      </span>
    ),
    estimate: (
      <span
        key="estimate"
        role="cell"
        className="truncate text-muted tabular-nums"
        title={
          estimate.total && estimate.total !== estimate.own
            ? `${estimate.own ? formatDuration(estimate.own) : 'None'} of its own, ${formatDuration(estimate.total)} with its sub-tasks`
            : undefined
        }
      >
        {estimate.total ? formatDuration(estimate.total) : <span className="text-faint">—</span>}
      </span>
    ),
    checklist: (
      <span key="checklist" role="cell" className="text-muted tabular-nums">
        {list.total > 0 ? `${list.done}/${list.total}` : <span className="text-faint">—</span>}
      </span>
    ),
    version: (
      <span key="version" role="cell" className="truncate">
        {task.version ? (
          <span className="rounded border border-border px-1.5 py-0.5 text-xs text-muted">{task.version}</span>
        ) : (
          <span className="text-faint">—</span>
        )}
      </span>
    ),
    service: (
      <span key="service" role="cell" className="flex min-w-0 items-center gap-1.5 text-muted">
        {service ? (
          <>
            {service.repo?.provider === 'github' ? (
              <GitHubMark className="size-3.5 shrink-0" />
            ) : (
              <GitBranch className="size-3.5 shrink-0" />
            )}
            <span className="truncate" title={services.map((s) => s.name).join(', ')}>
              {services.map((s) => s.name).join(', ')}
            </span>
          </>
        ) : (
          <span className="text-faint">—</span>
        )}
      </span>
    ),
    tags: (
      <span key="tags" role="cell" className="flex min-w-0 items-center gap-1 overflow-hidden">
        {task.tags?.length ? (
          task.tags.map((tag) => <TagChip key={tag} tag={tag} />)
        ) : (
          <span className="text-faint">—</span>
        )}
      </span>
    ),
    assignees: (
      <span key="assignees" role="cell" className="flex items-center">
        {people.length > 0 ? <AvatarStack people={people} max={3} size={20} /> : <span className="text-faint">—</span>}
      </span>
    ),
    links: (
      <span key="links" role="cell" className="flex items-center gap-1.5 text-muted">
        {task.issue && <CircleDot className="size-3.5" aria-label="Linked issue" />}
        {task.pullRequest && <GitPullRequest className="size-3.5 text-accent" aria-label="Linked pull request" />}
        {!task.issue && !task.pullRequest && <span className="text-faint">—</span>}
      </span>
    ),
    subTasks: (
      <span key="subTasks" role="cell" className="flex items-center gap-2 text-xs text-muted tabular-nums">
        {total > 0 ? (
          <>
            <span
              role="progressbar"
              aria-label="Sub-tasks done"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
              title={`${done} of ${total} sub-tasks done`}
              className="h-0.5 w-6 shrink-0 overflow-hidden rounded-full bg-border"
            >
              <span className="block h-full bg-accent" style={{ width: `${(done / total) * 100}%` }} />
            </span>
            {done}/{total}
          </>
        ) : (
          <span className="text-faint">—</span>
        )}
      </span>
    ),
    due: (
      <span key="due" role="cell" className="text-muted tabular-nums">
        {due ? (
          <span className={due.late ? 'text-danger' : ''}>{due.text}</span>
        ) : (
          <span className="text-faint">—</span>
        )}
      </span>
    ),
  };

  return (
    <>
      <div
        role="row"
        tabIndex={0}
        onClick={() => onOpen(task.id)}
        onContextMenu={(e) => openMenu(e, rowItems())}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onOpen(task.id);
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            const box = e.currentTarget.getBoundingClientRect();
            openMenuAt(box.left + 24, box.top + 24, rowItems());
          }
        }}
        style={{ ...gridOf(columns), paddingLeft: 8 + depth * 22 }}
        className={`group/row grid h-10 cursor-pointer items-center gap-3 border-b border-border pr-3 text-[13px] transition-colors duration-100 ${
          ticked ? 'bg-accent/8' : 'hover:bg-hover/60'
        }`}
      >
        <span role="cell" className="flex min-w-0 items-center gap-2">
          <input
            type="checkbox"
            disabled={readOnly}
            aria-label={`Select ${task.title}`}
            checked={ticked}
            onClick={(e) => e.stopPropagation()}
            onChange={() => onSelect(task.id)}
            className={`size-3.5 shrink-0 accent-accent ${ticked || selected.size > 0 ? '' : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100'} ${readOnly ? 'invisible' : ''}`}
          />
          {subs.length > 0 ? (
            <button
              type="button"
              aria-label={open ? 'Hide sub-tasks' : 'Show sub-tasks'}
              onClick={(e) => {
                e.stopPropagation();
                setOpen((o) => !o);
              }}
              className="grid size-5 shrink-0 place-items-center rounded text-muted hover:bg-active hover:text-foreground"
            >
              {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
          ) : (
            <span className="size-5 shrink-0" />
          )}
          <button
            type="button"
            aria-label={`Status: ${STATUSES.find((s) => s.id === task.status)?.label ?? task.status}`}
            onClick={statusMenu}
            className="grid size-5 shrink-0 place-items-center rounded hover:bg-active"
          >
            <StatusIcon status={task.status} className={`size-3.5 ${statusColor(task.status)}`} />
          </button>
          <AgentsPill agents={agents} compact />
          <TaskTypeIcon type={typeOf(task)} />
          {task.number ? (
            <span className="shrink-0 font-mono text-[11px] text-muted">{keyOf(project, task)}</span>
          ) : null}
          <span className={`min-w-16 truncate ${task.status === 'done' ? 'text-muted line-through' : ''}`}>
            {task.title}
          </span>
          {claim && (
            // The title keeps its room first: the claim shrinks to its holder's face in a narrow column.
            <span className="ml-auto flex max-w-[45%] min-w-4 pl-2">
              <ClaimChip claim={claim} short />
            </span>
          )}
        </span>
        {columns.map((id) => cells[id])}
      </div>
      {open &&
        subs.map((sub) => (
          <Rows
            key={sub.id}
            columns={columns}
            order={order}
            project={project}
            actions={actions}
            task={sub}
            depth={depth + 1}
            onOpen={onOpen}
            selected={selected}
            onSelect={onSelect}
          />
        ))}
    </>
  );
}

/** The groups a grouping makes of the tasks: the board's lanes, and the list's sections. */
export function groupsOf(
  project: Project,
  tasks: Task[],
  by: TaskGroupBy,
  nameOf: (id: string) => Assignee | null,
): Group[] {
  const none = (label: string, list: Task[], add: Group['add'], set?: Group['set']): Group[] =>
    list.length ? [{ id: 'none', label, icon: null, tasks: list, add, set }] : [];
  if (by === 'tag') {
    const first = (t: Task) => t.tags?.[0];
    return [
      ...tagsOf(tasks)
        .map((tag) => ({
          id: tag,
          label: tag,
          icon: <Tag className="size-3.5 text-muted" />,
          tasks: tasks.filter((t) => first(t) === tag),
          add: {},
        }))
        .filter((g) => g.tasks.length > 0),
      ...none(
        'No tag',
        tasks.filter((t) => !first(t)),
        {},
      ),
    ];
  }
  if (by === 'type') {
    return TASK_TYPES.map((t) => ({
      id: t.id,
      label: t.label,
      icon: <TaskTypeIcon type={t.id} />,
      tasks: tasks.filter((task) => typeOf(task) === t.id),
      add: { type: t.id },
      set: { type: t.id },
    })).filter((g) => g.tasks.length > 0);
  }
  if (by === 'member') {
    // A task goes in the lane of its first assignee; dropping it in a lane puts that one first.
    const lead = (t: Task) => (t.assignees ?? []).find((id) => nameOf(id));
    const ids = [
      'you',
      ...(project.team?.people ?? []).map((p) => p.id),
      ...(project.team?.members ?? []).map((m) => m.id),
    ];
    return [
      ...ids
        .flatMap((id) => {
          const who = nameOf(id);
          return who
            ? [
                {
                  id,
                  label: who.name,
                  icon: <AssigneeAvatar assignee={who} size={16} />,
                  tasks: tasks.filter((t) => lead(t) === id),
                  add: {},
                  set: { assignees: [id] },
                },
              ]
            : [];
        })
        .filter((g) => g.tasks.length > 0),
      ...none(
        'No one',
        tasks.filter((t) => !lead(t)),
        {},
        { assignees: [] },
      ),
    ];
  }
  if (by === 'priority') {
    return [
      ...PRIORITIES.map((p) => ({
        id: p.id,
        label: p.label,
        icon: <PriorityIcon priority={p.id} />,
        tasks: tasks.filter((t) => t.priority === p.id),
        add: { priority: p.id },
        set: { priority: p.id },
      })).filter((g) => g.tasks.length > 0),
      ...none(
        'No priority',
        tasks.filter((t) => t.priority === null),
        {},
        { priority: null },
      ),
    ];
  }
  if (by === 'version') {
    return [
      ...versionsOf(tasks).map((v) => ({
        id: v,
        label: v,
        icon: null,
        tasks: tasks.filter((t) => t.version === v),
        add: { version: v },
        set: { version: v },
      })),
      ...none(
        'No version',
        tasks.filter((t) => !t.version),
        {},
        { version: null },
      ),
    ];
  }
  if (by === 'service') {
    return [
      ...shownServices(project.services)
        .map((s) => ({
          id: s.id,
          label: s.name,
          icon: <GitBranch className="size-3.5 text-muted" />,
          tasks: tasks.filter((t) => t.serviceIds.includes(s.id)),
          add: { serviceId: s.id },
        }))
        .filter((g) => g.tasks.length > 0),
      ...none(
        'No service',
        tasks.filter((t) => t.serviceIds.length === 0),
        {},
      ),
    ];
  }
  return STATUSES.map((s) => ({
    id: s.id,
    label: s.label,
    icon: <StatusIcon status={s.id} className={`size-3.5 ${statusColor(s.id)}`} />,
    tasks: tasks.filter((t) => t.status === s.id),
    add: { status: s.id },
  })).filter((g) => g.tasks.length > 0);
}
