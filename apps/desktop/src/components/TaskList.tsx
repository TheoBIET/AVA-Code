import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CaretDownIcon,
  CaretRightIcon,
  CellSignalHighIcon,
  CircleDashedIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  PlusIcon,
  RecordIcon,
  ShapesIcon,
  SlidersHorizontalIcon,
  PersonSimpleRunIcon,
  TShirtIcon,
  TagIcon,
  TrashIcon,
  TreeStructureIcon,
  UserIcon,
  XIcon,
} from '@getnothing/icons';
import { type CSSProperties, type MouseEvent, type ReactNode, useContext, useState } from 'react';

import type { NewTask, Project, PropertyOption, SubTaskMode, Task, TaskFields, TaskGroupBy } from '@/lib/api';
import { TASK_LIST_COLUMNS_KEY, setSetting, useSettingValue } from '@/lib/appearance';
import { showsParent, taskName } from '@/lib/boardTasks';
import { pullOfTask, usePulls } from '@/lib/ci';
import { VIA, optionColour, propertyOfKey, rollupOf, valuesOf } from '@/lib/properties';
import { pullNoun } from '@/lib/pulls';
import { useClaim, useReadOnly } from '@/lib/shared';
import { sprintsOn } from '@/lib/sprints';
import {
  PRIORITIES,
  TASK_TYPES,
  assigneesOf,
  columnsOf as workflowColumns,
  isDone,
  ownColumn,
  shownColumns,
  statusLabel,
  dueLabel,
  formatPoints,
  keyOf,
  pointsOf,
  pointsTotal,
  servicesOf,
  shownServices,
  sizeOf,
  subTasks,
  taskFields,
  typeOf,
  versionsOf,
  workProgress,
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
import { AvaRig } from './ava/AvaRig';
import { CiDot } from './CiStatus';
import { ProviderMark } from './GitLabMark';
import { useOverlay } from './Overlay';
import { PriorityIcon } from './PriorityIcon';
import { ColumnIcon } from './StatusIcon';
import { TagChip, tagsOf } from './TaskActivity';
import { ClaimChip, pointsTitle, sizeTitle } from './TaskBoard';
import {
  AgentsPill,
  FocusContext,
  ProgressEdge,
  sizeItems,
  sprintItems,
  useCardDisplay,
  useTaskMenu,
} from './TaskCardParts';
import { TaskTypeIcon } from './TaskTypeIcon';
import { IconButton } from './ui';

type Props = {
  project: Project;
  actions: ProjectActions;
  /** The board tasks that pass the filters. */
  tasks: Task[];
  /**
   * How the view shows sub-tasks: folded under their parent (hidden), as rows of their own (cards) or indented under
   * it and open (nested).
   */
  subTasks?: SubTaskMode;
  /** What shows under a row when it opens; every sub-task by default. */
  subsOf?: (id: string) => Task[];
  groupBy: TaskGroupBy;
  onOpen: (id: string) => void;
  /** Opens the creation dialog with what the group starts its tasks with; null on a board that takes no change. */
  onNewTask: ((defaults: Omit<NewTask, 'title'>) => void) | null;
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
  /** A property's group: the option a task dropped in it takes first (null: none). */
  property?: { id: string; option: string | null };
};

type ColumnId = 'priority' | 'estimate' | 'version' | 'service' | 'tags' | 'assignees' | 'links' | 'due';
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
    label: 'Size',
    width: '64px',
    // Its own size first, then the points its sub-tasks add.
    key: ({ project, task }) => {
      const size = sizeOf(project.tasks, task);
      return size.points === null ? null : pointsOf(size.own) * 1000 + size.points;
    },
  },
  { id: 'version', label: 'Version', width: '88px', key: ({ task }) => task.version },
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
  { id: 'due', label: 'Due', width: '80px', key: ({ task }) => task.due ?? null },
];

/** The list's sort, kept on this Mac (the columns are a setting, `TASK_LIST_COLUMNS_KEY`). */
const SORT_KEY = 'taskList.sort';
const ALL_COLUMNS = COLUMN_DEFS.map((c) => c.id);

/** The columns settings.json names, in the list's order; all of them when it names none. */
function columnsOf(saved: unknown): ColumnId[] {
  return Array.isArray(saved) ? ALL_COLUMNS.filter((id) => saved.includes(id)) : ALL_COLUMNS;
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
  gridTemplateColumns: ['minmax(300px,1fr)', ...columns.map((id) => COLUMN_DEFS.find((c) => c.id === id)?.width)].join(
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
export function TaskList({
  project,
  actions,
  tasks,
  subTasks: mode = 'hidden',
  subsOf = (id) => subTasks(project.tasks, id),
  groupBy,
  onOpen,
  onNewTask,
}: Props) {
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setFolded((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const nameOf = useAssigneeOf(project);
  const groups = groupsOf(project, tasks, groupingOf(project, groupBy), nameOf);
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
  const columns = columnsOf(useSettingValue(TASK_LIST_COLUMNS_KEY));
  const [sort, setSort] = useState<Sort>(loadSort);
  const showColumn = (id: ColumnId, on: boolean) =>
    void setSetting(
      TASK_LIST_COLUMNS_KEY,
      ALL_COLUMNS.filter((c) => (c === id ? on : columns.includes(c))),
    );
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
    people: assigneesOf(project.tasks, task).all.flatMap((id) => nameOf(id) ?? []),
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
          {active && (sort.desc ? <ArrowDownIcon className="size-3" /> : <ArrowUpIcon className="size-3" />)}
        </button>
      </span>
    );
  };

  return (
    <div className="@container relative flex min-h-0 flex-1 flex-col gap-5 overflow-auto px-4 pt-1 pb-6">
      {groups.map((group) => {
        const closed = folded.has(group.id);
        const points = pointsTotal(group.tasks, project.tasks, mode === 'cards');
        return (
          <section key={group.id} aria-label={group.label} className="flex flex-col gap-1.5">
            <header className="group/header flex h-8 items-center gap-2 pl-1">
              <button
                type="button"
                aria-expanded={!closed}
                aria-label={closed ? `Show ${group.label}` : `Hide ${group.label}`}
                onClick={() => toggle(group.id)}
                className="flex h-7 press items-center gap-2 rounded-control pr-2 pl-1 text-[13px] font-semibold hover:bg-hover"
              >
                <CaretRightIcon
                  className={`size-3.5 text-faint transition-transform duration-150 ${closed ? '' : 'rotate-90'}`}
                />
                {group.icon}
                {group.label}
                <span className="num font-normal text-faint">{group.tasks.length}</span>
                {points !== null && (
                  <span className="num font-normal text-faint" title={pointsTitle(mode === 'cards')}>
                    {formatPoints(points)}
                  </span>
                )}
              </button>
              {onNewTask && (
                <IconButton
                  label={`Add a task to ${group.label}`}
                  size="sm"
                  onClick={() => onNewTask(group.add)}
                  className="opacity-0 group-hover/header:opacity-100 focus-visible:opacity-100"
                >
                  <PlusIcon />
                </IconButton>
              )}
            </header>
            {!closed && group.tasks.length > 0 && (
              <div
                role="table"
                aria-label={group.label}
                className="flex w-fit min-w-full flex-col overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]"
              >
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
                      className="absolute right-1 grid size-6 place-items-center rounded-control text-faint opacity-0 group-hover/columns:opacity-100 hover:bg-hover hover:text-foreground focus-visible:opacity-100"
                    >
                      <SlidersHorizontalIcon className="size-3.5" />
                    </button>
                  </div>
                )}
                {order(group.tasks).map((task) => (
                  <Rows
                    // A row opens its sub-tasks as the mode says when it comes: another mode, another row.
                    key={`${task.id}:${mode}`}
                    columns={columns}
                    order={order}
                    subsOf={subsOf}
                    opened={mode === 'nested'}
                    project={project}
                    actions={actions}
                    task={task}
                    depth={0}
                    onOpen={onOpen}
                    selected={selected}
                    onSelect={select}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}
      {groups.length === 0 && (
        <div className="flex flex-col items-center gap-3 py-14 text-muted">
          <AvaRig size={56} />
          No task matches these filters.
        </div>
      )}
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
    'flex h-7 press items-center gap-1.5 rounded-control px-2.5 text-[13px] text-muted hover:bg-hover hover:text-foreground';
  return (
    <div className="glass sticky bottom-2 z-10 mx-auto mt-4 flex animate-lift items-center gap-1 rounded-glass p-1 pl-3 glass-strong">
      <span className="pr-2 text-[13px] tabular-nums">{tasks.length} selected</span>
      <button
        type="button"
        className={button}
        onClick={(e) =>
          openMenu(
            e,
            shownColumns(project).map((s) => ({ label: s.name, onSelect: () => void all({ status: s.id }) })),
          )
        }
      >
        <CircleDashedIcon className="size-3.5" /> Status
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
        <CellSignalHighIcon className="size-3.5" /> Priority
      </button>
      <button
        type="button"
        className={button}
        onClick={(e) =>
          openMenu(
            e,
            sizeItems((size) => void all({ size })),
          )
        }
      >
        <TShirtIcon className="size-3.5" /> Size
      </button>
      {sprintsOn(project) && (
        <button
          type="button"
          className={button}
          onClick={(e) =>
            openMenu(
              e,
              sprintItems(project, null, (sprintId) => void all({ sprintId })),
            )
          }
        >
          <PersonSimpleRunIcon className="size-3.5" /> Sprint
        </button>
      )}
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
        <ShapesIcon className="size-3.5" /> Type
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
        <UserIcon className="size-3.5" /> Assignees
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
        <TagIcon className="size-3.5" /> Version
      </button>
      <button
        type="button"
        className={button}
        onClick={() => {
          const archived = !tasks.every((t) => t.archived);
          void all({ archived }).then(onDone);
        }}
      >
        <ArchiveIcon className="size-3.5" /> {tasks.every((t) => t.archived) ? 'Restore' : 'Archive'}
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
        <TrashIcon className="size-3.5" /> Delete
      </button>
      <button
        type="button"
        aria-label="Clear the selection"
        onClick={onDone}
        className="grid size-7 press place-items-center rounded-control text-muted hover:bg-hover hover:text-foreground"
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}

/** A task's row, and its sub-tasks' when unfolded. */
function Rows({
  columns,
  order,
  subsOf,
  opened,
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
  subsOf: (id: string) => Task[];
  /** Its sub-tasks show from the start. */
  opened: boolean;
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
  const [open, setOpen] = useState(opened);
  const { openMenu, menuKey } = useOverlay();
  const subs = order(subsOf(task.id));
  // A top row that is a sub-task names its parent (a list of sub-tasks as rows, or focused on several parents).
  const focus = useContext(FocusContext)?.focus ?? [];
  const parent =
    depth === 0 && showsParent(task, focus) ? project.tasks.find((t) => t.id === task.parentId) : undefined;
  const people = useTaskAssignees(project, task);
  const size = sizeOf(project.tasks, task);
  const due = dueLabel(task, project);
  const services = servicesOf(project, task);
  const pull = pullOfTask(usePulls(), task);
  const service = services[0];
  const save = (changes: Partial<Task>) =>
    void actions.updateTask(project.id, task.id, { ...taskFields(task), ...changes });
  const taskMenu = useTaskMenu({ project, actions, readOnly, onOpen });
  const rowItems = () => taskMenu(task);
  const statusMenu = (e: MouseEvent) => {
    if (readOnly) return; // The row opens the task instead.
    e.stopPropagation();
    openMenu(
      e,
      shownColumns(project, task.status).map((s) => ({
        label: s.name,
        checked: task.status === s.id,
        onSelect: () => save({ status: s.id }),
      })),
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
        title={size.points !== null ? sizeTitle(size) : undefined}
      >
        {size.own ?? (size.points !== null ? formatPoints(size.points) : <span className="text-faint">—</span>)}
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
            {service.repo ? (
              <ProviderMark provider={service.repo.provider} className="size-3.5 shrink-0" />
            ) : (
              <GitBranchIcon className="size-3.5 shrink-0" />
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
        {task.issue && <RecordIcon className="size-3.5" title="Linked issue" />}
        {task.pullRequest && (
          <GitPullRequestIcon className="size-3.5 text-accent" title={`Linked ${pullNoun(task.pullRequest)}`} />
        )}
        {pull && <CiDot pull={pull} />}
        {!task.issue && !task.pullRequest && <span className="text-faint">—</span>}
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
          if (menuKey(e, rowItems)) return;
          if (e.key === 'Enter') onOpen(task.id);
        }}
        style={{ ...gridOf(columns), paddingLeft: 8 + depth * 22 }}
        className={`group/row relative grid h-11 cursor-default items-center gap-3 border-b border-border pr-3 text-[13px] transition-colors duration-100 outline-none last:border-b-0 focus-visible:bg-hover ${
          ticked ? 'bg-accent-soft' : 'hover:bg-hover'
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
              {open ? <CaretDownIcon className="size-3.5" /> : <CaretRightIcon className="size-3.5" />}
            </button>
          ) : (
            <span className="size-5 shrink-0" />
          )}
          <button
            type="button"
            aria-label={`Status: ${statusLabel(project, task.status)}`}
            onClick={statusMenu}
            className="grid size-5 shrink-0 place-items-center rounded hover:bg-active"
          >
            <ColumnIcon project={project} status={task.status} className="size-3.5" />
          </button>
          <AgentsPill agents={agents} compact />
          <TaskTypeIcon type={typeOf(task)} />
          {task.number ? (
            <span className="num shrink-0 font-mono text-[11.5px] text-faint">{keyOf(project, task)}</span>
          ) : null}
          <span
            className={`min-w-16 truncate font-medium ${isDone(project, task.status) ? 'text-muted line-through' : ''}`}
          >
            {task.title}
          </span>
          {parent && (
            <button
              type="button"
              title={`Sub-task of ${parent.title}: open it`}
              onClick={(e) => {
                e.stopPropagation();
                onOpen(parent.id);
              }}
              className="flex max-w-[45%] min-w-0 shrink-[4] items-center gap-1 rounded px-1 text-xs text-muted hover:bg-active hover:text-foreground"
            >
              <TreeStructureIcon className="size-3.5 shrink-0" />
              <span className="truncate">{taskName(project, parent, 40)}</span>
            </button>
          )}
          {claim && (
            // The title keeps its room first: the claim shrinks to its holder's face in a narrow column.
            <span className="ml-auto flex max-w-[45%] min-w-4 pl-2">
              <ClaimChip claim={claim} short />
            </span>
          )}
          {/* Positioned on the row: the bar runs along its bottom hairline. */}
          <ProgressEdge progress={workProgress(project.tasks, task)} className="-bottom-px" />
        </span>
        {columns.map((id) => cells[id])}
      </div>
      {open &&
        subs.map((sub) => (
          <Rows
            key={sub.id}
            columns={columns}
            order={order}
            subsOf={subsOf}
            opened={opened}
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

/** The grouping as the board can make it: one by a property the project no longer has is by status. */
export function groupingOf(project: Project, by: TaskGroupBy): TaskGroupBy {
  if (!by.startsWith('property:') && !by.startsWith(VIA)) return by;
  return propertyOfKey(project, by.replace(/^property:/, '')) ? by : 'status';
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
  const byProperty =
    by.startsWith('property:') || by.startsWith(VIA) ? propertyOfKey(project, by.replace(/^property:/, '')) : null;
  if (byProperty) {
    // A task goes in the group of its first option (as a tag's or an assignee's); the rollup's groups are read-only.
    const { property, via } = byProperty;
    const first = (t: Task) => (via ? rollupOf(project, t) : valuesOf(project, t))[property.id]?.[0];
    const mark = (o: PropertyOption) => (
      <span aria-hidden className={`size-2.5 shrink-0 rounded-full bg-current ${optionColour(o)}`} />
    );
    return [
      ...property.options
        .map((o) => ({
          id: o.id,
          label: o.name,
          icon: mark(o),
          tasks: tasks.filter((t) => first(t) === o.id),
          add: via ? {} : { properties: { [property.id]: [o.id] } },
          ...(via ? {} : { property: { id: property.id, option: o.id } }),
        }))
        .filter((g) => g.tasks.length > 0),
      ...(tasks.some((t) => !first(t))
        ? [
            {
              id: 'none',
              label: via ? `No ${property.name} from its services` : `No ${property.name}`,
              icon: null,
              tasks: tasks.filter((t) => !first(t)),
              add: {},
              ...(via ? {} : { property: { id: property.id, option: null } }),
            },
          ]
        : []),
    ];
  }
  if (by === 'tag') {
    const first = (t: Task) => t.tags?.[0];
    return [
      ...tagsOf(tasks)
        .map((tag) => ({
          id: tag,
          label: tag,
          icon: <TagIcon className="size-3.5 text-muted" />,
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
    // A task goes in the lane of its first assignee, a sub-task's when it has none of its own; dropping it in a lane
    // puts that one first.
    const lead = (t: Task) => assigneesOf(project.tasks, t).all.find((id) => nameOf(id));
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
          icon: <GitBranchIcon className="size-3.5 text-muted" />,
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
  return workflowColumns(project)
    .map((s) => ({
      id: s.id,
      label: s.name,
      icon: <ColumnIcon project={project} status={s.id} className="size-3.5" />,
      tasks: tasks.filter((t) => ownColumn(project, t.status) === s.id),
      add: { status: s.id },
    }))
    .filter((g) => g.tasks.length > 0);
}
