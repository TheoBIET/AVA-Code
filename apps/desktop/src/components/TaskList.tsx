import {
  Archive,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleDot,
  GitBranch,
  GitPullRequest,
  Plus,
  SignalHigh,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { type MouseEvent, type ReactNode, useState } from 'react';

import type { NewTask, Project, Task, TaskGroupBy } from '@/lib/api';
import {
  PRIORITIES,
  STATUSES,
  dueLabel,
  progress,
  servicesOf,
  shownServices,
  subTasks,
  taskFields,
  versionsOf,
} from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';

import { GitHubMark } from './GitHubMark';
import { useOverlay } from './Overlay';
import { PriorityIcon } from './PriorityIcon';
import { StatusIcon, statusColor } from './StatusIcon';
import { NewTaskInput } from './TaskBoard';

type Props = {
  project: Project;
  actions: ProjectActions;
  /** The board tasks that pass the filters. */
  tasks: Task[];
  groupBy: TaskGroupBy;
  onOpen: (id: string) => void;
};

type Group = {
  id: string;
  label: string;
  icon: ReactNode;
  tasks: Task[];
  /** What a task added to the group gets. */
  add: Omit<NewTask, 'title'>;
};

// Links, sub-tasks and the date show when the list has the room.
const COLUMNS =
  'grid-cols-[minmax(0,1fr)_96px_80px_128px] @4xl:grid-cols-[minmax(0,1fr)_104px_88px_144px_52px_64px_72px]';
const WIDE = 'hidden @4xl:flex';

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
  const groups = groupsOf(project, tasks, groupBy);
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
              {
                <button
                  type="button"
                  onClick={() => setAdding(group.id)}
                  className="flex h-7 items-center gap-1 rounded px-2 text-[13px] text-muted opacity-0 group-hover/header:opacity-100 hover:bg-hover hover:text-foreground focus-visible:opacity-100"
                >
                  <Plus className="size-3.5" /> Add task
                </button>
              }
            </header>
            {!closed && (
              <div role="table" aria-label={group.label} className="flex flex-col">
                {group.tasks.length > 0 && (
                  <div
                    role="row"
                    className={`grid ${COLUMNS} h-8 items-center gap-3 border-b border-border pr-3 pl-8 text-xs text-faint`}
                  >
                    <span role="columnheader">Name</span>
                    <span role="columnheader">Priority</span>
                    <span role="columnheader">Version</span>
                    <span role="columnheader">Service</span>
                    <span role="columnheader" className={WIDE}>
                      Links
                    </span>
                    <span role="columnheader" className={WIDE}>
                      Sub-tasks
                    </span>
                    <span role="columnheader" className={WIDE}>
                      Due
                    </span>
                  </div>
                )}
                {group.tasks.map((task) => (
                  <Rows
                    key={task.id}
                    project={project}
                    actions={actions}
                    task={task}
                    depth={0}
                    onOpen={onOpen}
                    selected={selected}
                    onSelect={select}
                  />
                ))}
                {adding === group.id && (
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
      {picked.length > 0 && (
        <BulkBar project={project} actions={actions} tasks={picked} onDone={() => setSelected(new Set())} />
      )}
    </div>
  );
}

/** What to do to the ticked tasks: their status, priority, version, or delete them. */
function BulkBar({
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
  project,
  actions,
  task,
  depth,
  onOpen,
  selected,
  onSelect,
}: {
  project: Project;
  actions: ProjectActions;
  task: Task;
  depth: number;
  onOpen: (id: string) => void;
  selected: Set<string>;
  onSelect: (id: string) => void;
}) {
  const ticked = selected.has(task.id);
  const [open, setOpen] = useState(false);
  const { openMenu } = useOverlay();
  const subs = subTasks(project.tasks, task.id);
  const { done, total } = progress(project.tasks, task.id);
  const due = dueLabel(task);
  const services = servicesOf(project, task);
  const service = services[0];
  const save = (changes: Partial<Task>) =>
    void actions.updateTask(project.id, task.id, { ...taskFields(task), ...changes });
  const statusMenu = (e: MouseEvent) => {
    e.stopPropagation();
    openMenu(
      e,
      STATUSES.map((s) => ({ label: s.label, checked: task.status === s.id, onSelect: () => save({ status: s.id }) })),
    );
  };
  const priorityMenu = (e: MouseEvent) => {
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

  return (
    <>
      <div
        role="row"
        tabIndex={0}
        onClick={() => onOpen(task.id)}
        onKeyDown={(e) => e.key === 'Enter' && onOpen(task.id)}
        className={`group/row grid ${COLUMNS} h-10 cursor-pointer items-center gap-3 border-b border-border pr-3 text-[13px] transition-colors duration-100 ${
          ticked ? 'bg-accent/8' : 'hover:bg-hover/60'
        }`}
        style={{ paddingLeft: 8 + depth * 22 }}
      >
        <span role="cell" className="flex min-w-0 items-center gap-2">
          <input
            type="checkbox"
            aria-label={`Select ${task.title}`}
            checked={ticked}
            onClick={(e) => e.stopPropagation()}
            onChange={() => onSelect(task.id)}
            className={`size-3.5 shrink-0 accent-accent ${ticked || selected.size > 0 ? '' : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100'}`}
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
          <span className={`truncate ${task.status === 'done' ? 'text-muted line-through' : ''}`}>{task.title}</span>
        </span>
        <span role="cell">
          <button
            type="button"
            onClick={priorityMenu}
            className="flex h-7 items-center gap-1.5 rounded px-1.5 text-muted hover:bg-active hover:text-foreground"
          >
            <PriorityIcon priority={task.priority} />
            {PRIORITIES.find((p) => p.id === task.priority)?.label ?? <span className="text-faint">—</span>}
          </button>
        </span>
        <span role="cell" className="truncate">
          {task.version ? (
            <span className="rounded border border-border px-1.5 py-0.5 text-xs text-muted">{task.version}</span>
          ) : (
            <span className="text-faint">—</span>
          )}
        </span>
        <span role="cell" className="flex min-w-0 items-center gap-1.5 text-muted">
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
        <span role="cell" className={`${WIDE} items-center gap-1.5 text-muted`}>
          {task.issue && <CircleDot className="size-3.5" aria-label="Linked issue" />}
          {task.pullRequest && <GitPullRequest className="size-3.5 text-accent" aria-label="Linked pull request" />}
          {!task.issue && !task.pullRequest && <span className="text-faint">—</span>}
        </span>
        <span role="cell" className={`${WIDE} text-muted tabular-nums`}>
          {total > 0 ? `${done}/${total}` : <span className="text-faint">—</span>}
        </span>
        <span role="cell" className={`${WIDE} text-muted tabular-nums`}>
          {due ? (
            <span className={due.late ? 'text-danger' : ''}>{due.text}</span>
          ) : (
            <span className="text-faint">—</span>
          )}
        </span>
      </div>
      {open &&
        subs.map((sub) => (
          <Rows
            key={sub.id}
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

function groupsOf(project: Project, tasks: Task[], by: TaskGroupBy): Group[] {
  const none = (label: string, list: Task[], add: Group['add']): Group[] =>
    list.length ? [{ id: 'none', label, icon: null, tasks: list, add }] : [];
  if (by === 'priority') {
    return [
      ...PRIORITIES.map((p) => ({
        id: p.id,
        label: p.label,
        icon: <PriorityIcon priority={p.id} />,
        tasks: tasks.filter((t) => t.priority === p.id),
        add: { priority: p.id },
      })).filter((g) => g.tasks.length > 0),
      ...none(
        'No priority',
        tasks.filter((t) => t.priority === null),
        {},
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
      })),
      ...none(
        'No version',
        tasks.filter((t) => !t.version),
        {},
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
