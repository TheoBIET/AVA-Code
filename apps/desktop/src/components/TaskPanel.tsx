import { Trash2, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';

import { MAX_TASK_DEPTH, type Project, type Task, type TaskFields } from '@/lib/api';
import { STATUSES, ancestors, progress, shownServices, subTasks } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';

import { MarkdownEditor } from './MarkdownEditor';
import { StatusIcon, statusColor } from './StatusIcon';
import { NewTaskInput } from './TaskBoard';
import { Button, IconButton, Select } from './ui';

type Props = {
  project: Project;
  task: Task;
  actions: ProjectActions;
  onOpen: (id: string) => void;
  onClose: () => void;
};

/** The open task: its fields, saved as they change, and its sub-tasks. */
export function TaskPanel({ project, task, actions, onOpen, onClose }: Props) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [addingSub, setAddingSub] = useState(false);
  const parents = ancestors(project.tasks, task);
  const subs = subTasks(project.tasks, task.id);
  const { done, total } = progress(project.tasks, task.id);
  const canNest = parents.length < MAX_TASK_DEPTH;

  const fieldsOf = (t: Task): TaskFields => ({
    title: t.title,
    description: t.description,
    status: t.status,
    serviceId: t.serviceId,
  });
  const save = (changes: Partial<TaskFields>, target: Task = task) =>
    actions.updateTask(project.id, target.id, { ...fieldsOf(target), ...changes });

  async function remove() {
    // Deleting a sub-task shows its parent; deleting a board task closes the panel.
    const parentId = task.parentId;
    if (await actions.deleteTask(project.id, task.id)) {
      if (parentId) onOpen(parentId);
      else onClose();
    }
  }

  return (
    <aside
      aria-label="Task"
      onKeyDown={(e) => e.key === 'Escape' && !e.defaultPrevented && onClose()}
      className="flex w-[400px] shrink-0 animate-slide-in flex-col border-l border-border"
    >
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-3">
        <nav aria-label="Parent tasks" className="flex min-w-0 flex-1 items-center gap-1 text-muted">
          {parents.map((parent, i) => (
            <span key={parent.id} className="flex min-w-0 items-center gap-1">
              {i > 0 && <span className="text-faint">/</span>}
              <button
                type="button"
                onClick={() => onOpen(parent.id)}
                className="truncate rounded px-1 hover:bg-hover hover:text-foreground"
              >
                {parent.title}
              </button>
            </span>
          ))}
        </nav>
        {confirmDelete ? (
          <Button variant="danger" autoFocus onBlur={() => setConfirmDelete(false)} onClick={() => void remove()}>
            {total > 0 ? 'Delete with sub-tasks?' : 'Delete task?'}
          </Button>
        ) : (
          <IconButton label="Delete task" onClick={() => setConfirmDelete(true)}>
            <Trash2 className="size-4" />
          </IconButton>
        )}
        <IconButton label="Close" onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </header>

      <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        <TitleField task={task} onSave={(title) => void save({ title })} />

        <dl className="grid grid-cols-[80px_1fr] items-center gap-x-3 gap-y-1">
          <dt className="text-muted">Status</dt>
          <dd className="flex items-center gap-1">
            <StatusIcon status={task.status} className={statusColor(task.status)} />
            <Select
              aria-label="Status"
              value={task.status}
              onChange={(e) => {
                const status = STATUSES.find((s) => s.id === e.target.value)?.id;
                if (status) void save({ status });
              }}
            >
              {STATUSES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </Select>
          </dd>
          <dt className="text-muted">Service</dt>
          <dd>
            <Select
              aria-label="Service"
              value={task.serviceId ?? ''}
              onChange={(e) => void save({ serviceId: e.target.value || null })}
              className={task.serviceId ? '' : 'text-muted'}
            >
              <option value="">No service</option>
              {shownServices(project.services).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </dd>
        </dl>

        <MarkdownEditor
          label="Task description"
          placeholder="Add a description…"
          value={task.description}
          onSave={(description) => void save({ description })}
        />

        {(canNest || subs.length > 0) && (
          <section className="flex flex-col gap-2">
            <h3 className="flex items-center gap-2">
              <span className="font-medium">Sub-tasks</span>
              {total > 0 && (
                <span className="text-muted tabular-nums">
                  {done}/{total}
                </span>
              )}
            </h3>
            {subs.length > 0 && (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {subs.map((sub) => {
                  const nested = progress(project.tasks, sub.id);
                  return (
                    <li key={sub.id} className="flex h-9 items-center gap-2.5 px-3">
                      <input
                        type="checkbox"
                        aria-label={`Done: ${sub.title}`}
                        checked={sub.status === 'done'}
                        onChange={(e) => void save({ status: e.target.checked ? 'done' : 'todo' }, sub)}
                        className="size-3.5 accent-accent"
                      />
                      <button
                        type="button"
                        onClick={() => onOpen(sub.id)}
                        className={`min-w-0 flex-1 truncate text-left hover:underline ${sub.status === 'done' ? 'text-muted line-through' : ''}`}
                      >
                        {sub.title}
                      </button>
                      {nested.total > 0 && (
                        <span className="text-xs text-muted tabular-nums">
                          {nested.done}/{nested.total}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {canNest &&
              (addingSub ? (
                <NewTaskInput
                  placeholder="Sub-task title"
                  onSubmit={(title) => actions.createTask(project.id, { title, parentId: task.id })}
                  onDone={() => setAddingSub(false)}
                />
              ) : (
                <Button variant="ghost" className="self-start" onClick={() => setAddingSub(true)}>
                  Add sub-task
                </Button>
              ))}
          </section>
        )}
      </div>
    </aside>
  );
}

/** The title, edited in place; saved on Enter or when leaving it. */
function TitleField({ task, onSave }: { task: Task; onSave: (title: string) => void }) {
  const [title, setTitle] = useState(task.title);

  function commit(event?: FormEvent) {
    event?.preventDefault();
    if (title.trim() === '') setTitle(task.title);
    else if (title.trim() !== task.title) onSave(title);
  }

  return (
    <form onSubmit={commit}>
      <input
        aria-label="Task title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => commit()}
        className="w-full bg-transparent text-lg font-semibold tracking-[-0.01em] focus:outline-none focus-visible:outline-none"
      />
    </form>
  );
}
