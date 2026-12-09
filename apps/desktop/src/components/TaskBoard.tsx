import { CircleDot, GitBranch, GitPullRequest, Plus } from 'lucide-react';
import { type DragEvent, type FormEvent, type MouseEvent, useRef, useState } from 'react';

import type { Project, Task, TaskFields, TaskStatus } from '@/lib/api';
import { STATUSES, progress, subTasks } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';

import { GitHubMark } from './GitHubMark';
import { useOverlay } from './Overlay';
import { PriorityIcon } from './PriorityIcon';
import { StatusIcon, statusColor } from './StatusIcon';
import { TaskPanel } from './TaskPanel';
import { Input } from './ui';

type Props = { project: Project; actions: ProjectActions };

/** Where a dragged card would land: before `beforeId`, or last in the column. */
type Drop = { status: TaskStatus; beforeId: string | null };

/** The project's kanban: board tasks in three columns, dragged between them; a side panel for the open task. */
export function TaskBoard({ project, actions }: Props) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);

  const open = project.tasks.find((t) => t.id === openId) ?? null;
  const boardTasks = project.tasks.filter((t) => t.parentId === null);

  function endDrag() {
    setDragId(null);
    setDrop(null);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    if (dragId && drop && drop.beforeId !== dragId) {
      void actions.moveTask(project.id, dragId, drop.status, drop.beforeId);
    }
    endDrag();
  }

  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <div className="flex min-w-0 flex-1 gap-3 overflow-x-auto p-3">
        {STATUSES.map((status) => (
          <Column
            key={status.id}
            project={project}
            actions={actions}
            status={status.id}
            label={status.label}
            tasks={boardTasks.filter((t) => t.status === status.id)}
            openId={openId}
            dragId={dragId}
            drop={drop?.status === status.id ? drop : null}
            onOpen={setOpenId}
            onDragStart={setDragId}
            onDragOver={setDrop}
            onDrop={onDrop}
            onDragEnd={endDrag}
          />
        ))}
      </div>
      {open && (
        <TaskPanel
          key={open.id}
          project={project}
          task={open}
          actions={actions}
          onOpen={setOpenId}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  );
}

type ColumnProps = Props & {
  status: TaskStatus;
  label: string;
  tasks: Task[];
  openId: string | null;
  dragId: string | null;
  drop: Drop | null;
  onOpen: (id: string) => void;
  onDragStart: (id: string) => void;
  onDragOver: (drop: Drop) => void;
  onDrop: (event: DragEvent) => void;
  onDragEnd: () => void;
};

function Column({ project, actions, status, label, tasks, openId, dragId, drop, ...handlers }: ColumnProps) {
  const list = useRef<HTMLUListElement>(null);
  const [adding, setAdding] = useState(false);
  const { openMenu, confirm } = useOverlay();

  async function deleteTask(task: Task) {
    const subs = subTasks(project.tasks, task.id).length;
    const ok = await confirm({
      title: `Delete “${task.title}”?`,
      body:
        subs > 0
          ? `Its ${subs} sub-task${subs === 1 ? '' : 's'} go with it. This cannot be undone.`
          : 'This cannot be undone.',
      confirmLabel: 'Delete task',
      danger: true,
    });
    if (ok) await actions.deleteTask(project.id, task.id);
  }

  // The card the pointer is above the middle of comes after the drop point.
  function dragOver(event: DragEvent) {
    if (!dragId) return;
    event.preventDefault();
    const cards = [...(list.current?.querySelectorAll<HTMLElement>('[data-task-id]') ?? [])];
    const below = cards.find((card) => {
      const box = card.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    });
    const beforeId = below?.dataset.taskId ?? null;
    if (drop?.beforeId !== beforeId) handlers.onDragOver({ status, beforeId });
  }

  const indicator = <li aria-hidden="true" className="h-0.5 rounded-full bg-accent" />;

  return (
    <section
      aria-label={label}
      onDragOver={dragOver}
      onDrop={handlers.onDrop}
      className="flex w-68 shrink-0 flex-col rounded-lg bg-window"
    >
      <h2 className="flex h-10 shrink-0 items-center gap-2 px-3">
        <StatusIcon status={status} className={statusColor(status)} />
        <span className="font-medium">{label}</span>
        <span className="text-muted tabular-nums">{tasks.length}</span>
      </h2>
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5">
        <ul ref={list} className="flex flex-col gap-1.5">
          {tasks.map((task) => (
            <li key={task.id} data-task-id={task.id} className="flex flex-col gap-1.5">
              {drop?.beforeId === task.id && indicator}
              <Card
                project={project}
                task={task}
                selected={task.id === openId}
                dragging={task.id === dragId}
                onOpen={() => handlers.onOpen(task.id)}
                onContextMenu={(e) =>
                  openMenu(e, [
                    { label: 'Open', onSelect: () => handlers.onOpen(task.id) },
                    'separator',
                    ...STATUSES.map((option) => ({
                      label: option.label,
                      checked: task.status === option.id,
                      onSelect: () =>
                        void actions.updateTask(project.id, task.id, { ...fields(task), status: option.id }),
                    })),
                    'separator',
                    { label: 'Copy title', onSelect: () => void navigator.clipboard.writeText(task.title) },
                    'separator',
                    { label: 'Delete task…', danger: true, onSelect: () => void deleteTask(task) },
                  ])
                }
                onDragStart={() => handlers.onDragStart(task.id)}
                onDragEnd={handlers.onDragEnd}
              />
            </li>
          ))}
          {drop && drop.beforeId === null && indicator}
        </ul>
        {adding ? (
          <NewTaskInput
            onSubmit={(title) => actions.createTask(project.id, { title, status })}
            onDone={() => setAdding(false)}
          />
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex h-8 items-center gap-1.5 rounded-md px-2 text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground"
          >
            <Plus className="size-4" /> Add task
          </button>
        )}
      </div>
    </section>
  );
}

type CardProps = {
  project: Project;
  task: Task;
  selected: boolean;
  dragging: boolean;
  onOpen: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onContextMenu: (event: MouseEvent) => void;
};

function Card({ project, task, selected, dragging, onOpen, onDragStart, onDragEnd, onContextMenu }: CardProps) {
  const service = project.services.find((s) => s.id === task.serviceId);
  const { done, total } = progress(project.tasks, task.id);

  return (
    <button
      type="button"
      draggable
      onClick={onOpen}
      onContextMenu={onContextMenu}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', task.title);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      aria-pressed={selected}
      className={`flex w-full flex-col gap-2 rounded-lg border bg-panel px-3 py-2.5 text-left transition-colors duration-100 hover:border-border-strong ${selected ? 'border-accent' : 'border-border'} ${dragging ? 'opacity-40' : ''}`}
    >
      <span className="flex items-start gap-2">
        {task.priority && <PriorityIcon priority={task.priority} className="mt-0.5 text-muted" />}
        <span className={`line-clamp-3 ${task.status === 'done' ? 'text-muted' : ''}`}>{task.title}</span>
      </span>
      {(service || total > 0 || task.pullRequest || task.issue) && (
        <span className="flex items-center gap-3 text-xs text-muted">
          {service && (
            <span className="flex min-w-0 items-center gap-1.5">
              {service.repo?.provider === 'github' ? (
                <GitHubMark className="size-3.5 shrink-0" />
              ) : (
                <GitBranch className="size-3.5 shrink-0" />
              )}
              <span className="truncate">{service.name}</span>
            </span>
          )}
          {(task.pullRequest || task.issue) && (
            <span className="flex shrink-0 items-center gap-1.5">
              {task.issue && <CircleDot className="size-3.5" aria-label="Linked issue" />}
              {task.pullRequest && <GitPullRequest className="size-3.5 text-accent" aria-label="Linked pull request" />}
            </span>
          )}
          {total > 0 && (
            <span className="ml-auto flex shrink-0 items-center gap-1 tabular-nums">
              <StatusIcon status={done === total ? 'done' : 'inProgress'} className="size-3.5" />
              {done}/{total}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

/** A title field that creates one task per Enter and stays open for the next; Escape or leaving it empty closes it. */
export function NewTaskInput({
  onSubmit,
  onDone,
  placeholder = 'Task title',
}: {
  onSubmit: (title: string) => Promise<boolean>;
  onDone: () => void;
  placeholder?: string;
}) {
  const [title, setTitle] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (title.trim() === '') return onDone();
    if (await onSubmit(title)) setTitle('');
  }

  return (
    <form onSubmit={submit}>
      <Input
        autoFocus
        aria-label={placeholder}
        placeholder={placeholder}
        className="w-full"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault(); // Closes this field only, not the task panel around it.
          onDone();
        }}
        onBlur={() => title.trim() === '' && onDone()}
      />
    </form>
  );
}

function fields(task: Task): TaskFields {
  return {
    title: task.title,
    description: task.description,
    status: task.status,
    serviceId: task.serviceId,
    priority: task.priority,
    pullRequest: task.pullRequest,
    issue: task.issue,
  };
}
