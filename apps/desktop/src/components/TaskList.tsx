import { ChevronDown, ChevronRight, CircleDot, GitBranch, GitPullRequest, Plus } from 'lucide-react';
import { type MouseEvent, type ReactNode, useState } from 'react';

import type { NewTask, Project, Task, TaskGroupBy } from '@/lib/api';
import { PRIORITIES, STATUSES, dueLabel, progress, shownServices, subTasks, taskFields, versionsOf } from '@/lib/tasks';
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

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-auto px-4 pt-2 pb-6">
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
                  <Rows key={task.id} project={project} actions={actions} task={task} depth={0} onOpen={onOpen} />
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
}: {
  project: Project;
  actions: ProjectActions;
  task: Task;
  depth: number;
  onOpen: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const { openMenu } = useOverlay();
  const subs = subTasks(project.tasks, task.id);
  const { done, total } = progress(project.tasks, task.id);
  const due = dueLabel(task);
  const service = project.services.find((s) => s.id === task.serviceId);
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
        className={`grid ${COLUMNS} h-10 cursor-pointer items-center gap-3 border-b border-border pr-3 text-[13px] transition-colors duration-100 hover:bg-hover/60`}
        style={{ paddingLeft: 8 + depth * 22 }}
      >
        <span role="cell" className="flex min-w-0 items-center gap-2">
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
              <span className="truncate">{service.name}</span>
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
          <Rows key={sub.id} project={project} actions={actions} task={sub} depth={depth + 1} onOpen={onOpen} />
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
          tasks: tasks.filter((t) => t.serviceId === s.id),
          add: { serviceId: s.id },
        }))
        .filter((g) => g.tasks.length > 0),
      ...none(
        'No service',
        tasks.filter((t) => t.serviceId === null),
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
