import { PlusIcon, ProhibitIcon, XIcon } from '@getnothing/icons';

import type { ColumnCategory, Project, Task } from '@/lib/api';
import { taskFields, categoryOf, isDone } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';

import { type MenuItem, useOverlay } from './Overlay';
import { ColumnIcon } from './StatusIcon';
import { Button, IconButton } from './ui';

/** The tasks `task` waits on that are not done yet. */
export function openBlockers(tasks: Task[], task: Task, project?: Pick<Project, 'workflow'>): Task[] {
  return (task.blockedBy ?? []).flatMap((id) => {
    const t = tasks.find((x) => x.id === id);
    return t && !isDone(project, t.status) && !t.archived ? [t] : [];
  });
}

/** Whether `task` waits on `other`, directly or through the tasks it waits on. */
function waitsOn(tasks: Task[], task: string, other: string): boolean {
  const seen = new Set<string>();
  const todo = [task];
  while (todo.length) {
    const next = todo.pop();
    if (next === undefined || seen.has(next)) continue;
    seen.add(next);
    for (const b of tasks.find((t) => t.id === next)?.blockedBy ?? []) {
      if (b === other) return true;
      todo.push(b);
    }
  }
  return false;
}

/** Shown first: what is being worked on, then what comes next. */
const ORDER: ColumnCategory[] = ['started', 'review', 'todo', 'backlog', 'done'];

/** A task's dependencies: the tasks it requires (they block it) and the tasks it blocks. */
export function TaskLinks({
  project,
  task,
  actions,
  readOnly,
  onOpen,
}: {
  project: Project;
  task: Task;
  actions: ProjectActions;
  readOnly: boolean;
  onOpen: (id: string) => void;
}) {
  const { openMenu } = useOverlay();
  const tasks = project.tasks;
  const blockedBy = (task.blockedBy ?? []).flatMap((id) => tasks.find((t) => t.id === id) ?? []);
  const blocks = tasks.filter((t) => t.blockedBy?.includes(task.id));
  if (readOnly && blockedBy.length === 0 && blocks.length === 0) return null;

  const setBlockers = (target: Task, ids: string[]) =>
    actions.updateTask(project.id, target.id, { ...taskFields(target), blockedBy: ids });

  // Tasks that can be linked: on the board, not this one, not already linked, and no loop.
  const candidates = (excluded: (t: Task) => boolean) =>
    tasks
      .filter((t) => t.id !== task.id && !t.archived && !excluded(t))
      .sort((a, b) => ORDER.indexOf(categoryOf(project, a.status)) - ORDER.indexOf(categoryOf(project, b.status)))
      .slice(0, 40);

  const add = (e: React.MouseEvent) =>
    openMenu(e, [
      {
        label: 'Blocked by…',
        submenu: menuOf(
          candidates((t) => blockedBy.some((b) => b.id === t.id) || waitsOn(tasks, t.id, task.id)),
          (t) => void setBlockers(task, [...(task.blockedBy ?? []), t.id]),
        ),
      },
      {
        label: 'Blocks…',
        submenu: menuOf(
          candidates((t) => blocks.some((b) => b.id === t.id) || waitsOn(tasks, task.id, t.id)),
          (t) => void setBlockers(t, [...(t.blockedBy ?? []), task.id]),
        ),
      },
    ]);

  const waiting = openBlockers(tasks, task, project).length;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-center gap-2 text-[13px]">
        <span className="font-medium">Dependencies</span>
        {waiting > 0 && (
          <span className="flex items-center gap-1 text-xs text-warning">
            <ProhibitIcon className="size-3.5" /> Waiting on {waiting} {waiting === 1 ? 'task' : 'tasks'}
          </span>
        )}
      </h3>
      {(blockedBy.length > 0 || blocks.length > 0) && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {blockedBy.map((t) => (
            <Link
              key={`by-${t.id}`}
              kind="Blocked by"
              project={project}
              task={t}
              readOnly={readOnly}
              onOpen={onOpen}
              onRemove={() =>
                void setBlockers(
                  task,
                  (task.blockedBy ?? []).filter((id) => id !== t.id),
                )
              }
            />
          ))}
          {blocks.map((t) => (
            <Link
              key={`blocks-${t.id}`}
              kind="Blocks"
              project={project}
              task={t}
              readOnly={readOnly}
              onOpen={onOpen}
              onRemove={() =>
                void setBlockers(
                  t,
                  (t.blockedBy ?? []).filter((id) => id !== task.id),
                )
              }
            />
          ))}
        </ul>
      )}
      {!readOnly && (
        <Button variant="ghost" className="self-start" onClick={add}>
          <PlusIcon className="size-4" /> Add dependency
        </Button>
      )}
    </section>
  );
}

function menuOf(tasks: Task[], onPick: (t: Task) => void): MenuItem[] {
  if (tasks.length === 0) return [{ label: 'No other task', disabled: true }];
  return tasks.map((t) => ({ label: t.title, onSelect: () => onPick(t) }));
}

function Link({
  kind,
  project,
  task,
  readOnly,
  onOpen,
  onRemove,
}: {
  kind: string;
  project: Project;
  task: Task;
  readOnly: boolean;
  onOpen: (id: string) => void;
  onRemove: () => void;
}) {
  return (
    <li className="group flex h-10 items-center gap-2.5 px-3">
      <span className="w-20 shrink-0 text-xs text-muted">{kind}</span>
      <ColumnIcon project={project} status={task.status} className="size-3.5" />
      <button
        type="button"
        onClick={() => onOpen(task.id)}
        className={`min-w-0 flex-1 truncate text-left hover:underline ${isDone(project, task.status) ? 'text-muted line-through' : ''}`}
      >
        {task.title}
      </button>
      {!readOnly && (
        <IconButton
          label={`Remove link to ${task.title}`}
          onClick={onRemove}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        >
          <XIcon className="size-3.5" />
        </IconButton>
      )}
    </li>
  );
}
