import {
  ArchiveIcon,
  ArrowSquareOutIcon,
  BoxArrowUpIcon,
  CalendarDotsIcon,
  CaretRightIcon,
  CubeIcon,
  EyeIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  PersonSimpleRunIcon,
  PlusIcon,
  RecordIcon,
  TShirtIcon,
  TagIcon,
  TrashIcon,
  UserPlusIcon,
  XIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  MAX_TASK_DEPTH,
  type NewPerson,
  type Project,
  type ProjectSessions,
  type Task,
  type TaskFields,
  api,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { mergeReady, pullOfTask, usePulls } from '@/lib/ci';
import { changeNoun, forgeOfUrl, projectForge } from '@/lib/forge';
import { formatAgo } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import { openPull, parsePullUrl, pullLabel } from '@/lib/pulls';
import { refreshShared, useClaim, useReadOnly, useSharedContext } from '@/lib/shared';
import { openSprints, sprintOf, sprintsOn } from '@/lib/sprints';
import {
  PRIORITIES,
  SIZES,
  doneColumn,
  firstOf,
  isDone,
  shownColumns,
  TASK_TYPES,
  ancestors,
  dueLabel,
  formatPoints,
  keyOf,
  progress,
  servicesOf,
  shownServices,
  sizeOf,
  subTasks,
  taskFields,
  typeOf,
  versionsOf,
  pullsOfTask,
} from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import { useBots } from '@/lib/workforce';

import { AssigneeAvatar, assigneeItems, useEveryone, useRepoPeople, useTaskAssignees } from './Assignees';
import { CiChecks } from './CiStatus';
import { MarkdownEditor } from './MarkdownEditor';
import { useOverlay } from './Overlay';
import { PriorityIcon } from './PriorityIcon';
import { TaskPropertyRows } from './PropertyFields';
import { ColumnIcon } from './StatusIcon';
import { TagsField, TaskActivityFeed, tagsOf } from './TaskActivity';
import { ClaimChip, NewTaskInput } from './TaskBoard';
import { TaskLinks } from './TaskLinks';
import { TaskTypeIcon } from './TaskTypeIcon';
import { Button, IconButton } from './ui';

type Props = {
  project: Project;
  task: Task;
  actions: ProjectActions;
  onOpen: (id: string) => void;
  onClose: () => void;
};

/**
 * The open task in a modal, as Linear and Notion lay it out: the title, description and sub-tasks on the left, its
 * properties in a column on the right. Fields save as they change.
 */
export function TaskModal({ project, task, actions, onOpen, onClose }: Props) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { openMenu } = useOverlay();
  // A shared board offline, or the user a viewer: everything shows, nothing changes.
  const readOnly = useReadOnly();
  // Loads the bots for the assignees' faces and names.
  useBots();
  const size = sizeOf(project.tasks, task);
  const [addingSub, setAddingSub] = useState(false);
  const parents = ancestors(project.tasks, task);
  const subs = subTasks(project.tasks, task.id);
  const { done, total } = progress(project.tasks, task.id, project);
  const canNest = parents.length < MAX_TASK_DEPTH;
  // The versions tasks use, then the services' releases and tags.
  const [published, setPublished] = useState<string[]>(() => peek<string[]>(`versions:${project.id}`) ?? []);
  useEffect(() => {
    void api.projectVersions(project.id).then(
      (list) => setPublished(keep(`versions:${project.id}`, list)),
      () => {},
    );
  }, [project.id]);
  const versions = [...new Set([...versionsOf(project.tasks), ...published])];
  const pull = pullOfTask(usePulls(), task);
  const reviewable = task.pullRequest ? parsePullUrl(task.pullRequest) : null;
  const pulls = pullsOfTask(task);

  const save = (changes: Partial<TaskFields>, target: Task = task) =>
    actions.updateTask(project.id, target.id, { ...taskFields(target), ...changes });

  function remove() {
    // Deleting a sub-task shows its parent; deleting a board task closes the modal. At once: the task leaves the
    // board as it is asked, and a failure puts it back with a toast.
    const parentId = task.parentId;
    if (parentId) onOpen(parentId);
    else onClose();
    void actions.deleteTask(project.id, task.id);
  }

  // In the body: the board's entry animation would otherwise hold the modal inside it.
  return createPortal(
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/25 p-[max(24px,4vh)_max(24px,5vw)] backdrop-blur-[6px] dark:bg-black/45"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => e.key === 'Escape' && !e.defaultPrevented && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={task.title}
        className="glass relative flex size-full max-h-[880px] max-w-[1120px] animate-sheet flex-col overflow-hidden rounded-sheet p-2"
      >
        {/* A glass sheet: where the task sits and its actions on the glass, the task itself on an opaque plate. */}
        <header className="flex h-10 shrink-0 items-center gap-1 pr-0.5 pl-3">
          <nav aria-label="Parent tasks" className="flex min-w-0 flex-1 items-center gap-1 text-[13px] text-muted">
            <span className="shrink-0">{project.name}</span>
            {parents.map((parent) => (
              <span key={parent.id} className="flex min-w-0 items-center gap-1">
                <CaretRightIcon className="size-3.5 shrink-0 text-faint" />
                <button
                  type="button"
                  onClick={() => onOpen(parent.id)}
                  className="truncate rounded-chip px-1 hover:bg-hover hover:text-foreground"
                >
                  {parent.title}
                </button>
              </span>
            ))}
            <CaretRightIcon className="size-3.5 shrink-0 text-faint" />
            {task.number ? (
              <span className="shrink-0 font-mono text-[11.5px] text-faint">{keyOf(project, task)}</span>
            ) : null}
            <span className="truncate font-medium text-foreground">{task.title}</span>
          </nav>
          {!readOnly && (
            <>
              <IconButton
                label={task.archived ? 'Restore task' : 'Archive task'}
                onClick={() => void save({ archived: !task.archived })}
              >
                {task.archived ? <BoxArrowUpIcon className="size-4" /> : <ArchiveIcon className="size-4" />}
              </IconButton>
              {confirmDelete ? (
                <Button variant="danger" autoFocus onBlur={() => setConfirmDelete(false)} onClick={remove}>
                  {total > 0 ? 'Delete with sub-tasks?' : 'Delete task?'}
                </Button>
              ) : (
                <IconButton label="Delete task" onClick={() => setConfirmDelete(true)}>
                  <TrashIcon className="size-4" />
                </IconButton>
              )}
            </>
          )}
          <IconButton label="Close" onClick={onClose}>
            <XIcon className="size-4" />
          </IconButton>
        </header>

        <div className="flex min-h-0 flex-1 gap-2">
          <main className="flex min-w-0 flex-1 flex-col gap-6 overflow-y-auto rounded-plate bg-panel px-12 py-9 shadow-[inset_0_0_0_1px_var(--color-border)]">
            <TitleField task={task} readOnly={readOnly} onSave={(title) => save({ title })} />
            <ClaimBar project={project} taskId={task.id} />

            <MarkdownEditor
              label="Task description"
              placeholder="Add a description…"
              value={task.description}
              readOnly={readOnly}
              onSave={(description) => save({ description })}
            />

            {((canNest && !readOnly) || subs.length > 0) && (
              <section className="flex flex-col gap-2">
                <h3 className="flex items-center gap-2 text-[13px]">
                  <span className="font-medium">Sub-tasks</span>
                  {total > 0 && (
                    <span className="text-muted tabular-nums">
                      {done}/{total}
                    </span>
                  )}
                </h3>
                {subs.length > 0 && (
                  <ul className="divide-y divide-border rounded-control bg-plate-2">
                    {subs.map((sub) => {
                      const nested = progress(project.tasks, sub.id, project);
                      return (
                        <li key={sub.id} className="flex h-10 items-center gap-2.5 px-3">
                          <input
                            type="checkbox"
                            aria-label={`Done: ${sub.title}`}
                            checked={isDone(project, sub.status)}
                            disabled={readOnly}
                            onChange={(e) =>
                              void save(
                                { status: e.target.checked ? doneColumn(project) : firstOf(project, 'todo') },
                                sub,
                              )
                            }
                            className="size-3.5 accent-accent"
                          />
                          <ColumnIcon project={project} status={sub.status} className="size-3.5" />
                          <button
                            type="button"
                            onClick={() => onOpen(sub.id)}
                            className={`min-w-0 flex-1 truncate text-left hover:underline ${isDone(project, sub.status) ? 'text-muted line-through' : ''}`}
                          >
                            {sub.title}
                          </button>
                          {sub.priority && <PriorityIcon priority={sub.priority} className="text-muted" />}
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
                  !readOnly &&
                  (addingSub ? (
                    <NewTaskInput
                      placeholder="Sub-task title"
                      onSubmit={(title) => actions.createTask(project.id, { title, parentId: task.id })}
                      onDone={() => setAddingSub(false)}
                    />
                  ) : (
                    <Button variant="ghost" className="self-start" onClick={() => setAddingSub(true)}>
                      <PlusIcon className="size-4" /> Add sub-task
                    </Button>
                  ))}
              </section>
            )}

            <TaskLinks project={project} task={task} actions={actions} readOnly={false} onOpen={onOpen} />

            <TaskSessions project={project} taskId={task.id} />

            <TaskActivityFeed project={project} task={task} actions={actions} />
          </main>

          <aside aria-label="Properties" className="flex w-72 shrink-0 flex-col gap-1 overflow-y-auto px-1.5 py-2">
            <h3 className="px-2 pb-1 text-xs font-medium text-muted">Properties</h3>
            {/* Off on a board that takes no change: every select, field and button inside. */}
            <fieldset disabled={readOnly} className="contents">
              <Property label="Status">
                <ColumnIcon project={project} status={task.status} />
                <PropertySelect
                  label="Status"
                  value={task.status}
                  onChange={(value) => {
                    const status = shownColumns(project, task.status).find((s) => s.id === value)?.id;
                    if (status) void save({ status });
                  }}
                >
                  {shownColumns(project, task.status).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </PropertySelect>
              </Property>
              <Property label="Type">
                <TaskTypeIcon type={typeOf(task)} />
                <PropertySelect
                  label="Type"
                  value={typeOf(task)}
                  onChange={(value) => {
                    const type = TASK_TYPES.find((t) => t.id === value)?.id;
                    if (type) void save({ type });
                  }}
                >
                  {TASK_TYPES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </PropertySelect>
              </Property>
              <AssigneesField project={project} task={task} actions={actions} />
              <Property label="Priority">
                <PriorityIcon priority={task.priority} className="text-muted" />
                <PropertySelect
                  label="Priority"
                  value={task.priority ?? ''}
                  empty={!task.priority}
                  onChange={(value) => void save({ priority: PRIORITIES.find((p) => p.id === value)?.id ?? null })}
                >
                  <option value="">No priority</option>
                  {PRIORITIES.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </PropertySelect>
              </Property>
              <Property label="Size">
                <TShirtIcon className="size-3.5 shrink-0 text-muted" />
                <PropertySelect
                  label="Size"
                  value={task.size ?? ''}
                  empty={!task.size}
                  onChange={(value) => void save({ size: SIZES.find((s) => s.id === value)?.id ?? null })}
                >
                  <option value="">No size</option>
                  {SIZES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label} · {s.hint.toLowerCase()}
                    </option>
                  ))}
                </PropertySelect>
                {size.fromSubTasks && size.points !== null && (
                  <span
                    className="shrink-0 truncate text-[13px] text-muted tabular-nums"
                    title="Sizes as points, with its sub-tasks"
                  >
                    {formatPoints(size.points)}
                  </span>
                )}
              </Property>
              {sprintsOn(project) && (
                <Property label="Sprint">
                  <PersonSimpleRunIcon className="size-3.5 shrink-0 text-muted" />
                  <PropertySelect
                    label="Sprint"
                    value={task.sprintId ?? ''}
                    empty={!task.sprintId}
                    onChange={(value) => void save({ sprintId: value || null })}
                  >
                    <option value="">No sprint</option>
                    {/* A closed sprint stays listed for the tasks it holds, not to plan new ones into. */}
                    {sprintOf(project, task)?.state === 'closed' && (
                      <option value={task.sprintId ?? ''} disabled>
                        {sprintOf(project, task)?.name} (closed)
                      </option>
                    )}
                    {openSprints(project).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {s.state === 'active' ? ' (current)' : ''}
                      </option>
                    ))}
                  </PropertySelect>
                </Property>
              )}
              <Property label="Version">
                <TagIcon className="size-3.5 shrink-0 text-muted" />
                <VersionField value={task.version} versions={versions} onSave={(version) => save({ version })} />
              </Property>
              <Property label="Tags">
                <TagsField
                  tags={task.tags ?? []}
                  known={tagsOf(project.tasks)}
                  onSave={(tags) => void save({ tags })}
                />
              </Property>
              <Property label="Due date">
                <CalendarDotsIcon
                  className={`size-3.5 shrink-0 ${dueLabel(task, project)?.late ? 'text-danger' : 'text-muted'}`}
                />
                <input
                  type="date"
                  aria-label="Due date"
                  value={task.due ?? ''}
                  onChange={(e) => void save({ due: e.target.value || null })}
                  className={`h-7 min-w-0 flex-1 rounded bg-transparent px-1.5 text-[13px] outline-none hover:bg-hover focus:bg-hover ${task.due ? 'text-foreground' : 'text-muted'}`}
                />
              </Property>
              <Property label="Services">
                <CubeIcon className="size-3.5 shrink-0 text-muted" />
                <button
                  type="button"
                  aria-label="Services"
                  onClick={(e) =>
                    openMenu(e, [
                      ...shownServices(project.services).map((s) => ({
                        label: s.name,
                        checked: task.serviceIds.includes(s.id),
                        onSelect: () => {
                          const ids = task.serviceIds.includes(s.id)
                            ? task.serviceIds.filter((id) => id !== s.id)
                            : [...task.serviceIds, s.id];
                          void save({ serviceIds: ids, serviceId: ids[0] ?? null });
                        },
                      })),
                      ...(task.serviceIds.length
                        ? [
                            'separator' as const,
                            { label: 'No service', onSelect: () => void save({ serviceIds: [], serviceId: null }) },
                          ]
                        : []),
                    ])
                  }
                  className={`flex h-7 min-w-0 flex-1 items-center truncate rounded px-1.5 text-left text-[13px] outline-none hover:bg-hover focus-visible:bg-hover ${task.serviceIds.length ? 'text-foreground' : 'text-muted'}`}
                >
                  <span className="truncate">
                    {servicesOf(project, task)
                      .map((s) => s.name)
                      .join(', ') || 'No service'}
                  </span>
                </button>
              </Property>
              <TaskPropertyRows
                project={project}
                task={task}
                readOnly={readOnly}
                onSave={(properties) => void save({ properties })}
              />
            </fieldset>
            <div className="mx-2 my-2 border-t border-border" />
            <Property label={changeNoun(forgeOfUrl(task.pullRequest) ?? projectForge(project), { capital: true })}>
              <GitPullRequestIcon className="size-3.5 shrink-0 text-muted" />
              <LinkField
                label="Pull request or merge request"
                value={task.pullRequest}
                readOnly={readOnly}
                onSave={(pullRequest) => save({ pullRequest })}
              />
              {reviewable && (
                <IconButton
                  label={`Review ${pullLabel(reviewable)} in AVA: approve, request changes, merge`}
                  size="sm"
                  onClick={() => openPull(reviewable.url, project.id)}
                >
                  <EyeIcon />
                </IconButton>
              )}
            </Property>
            {/* A multi-repo session's task: one pull request per repository, the first above. */}
            {pulls.slice(1).map((url, i) => (
              <Property key={url} label={`${changeNoun(forgeOfUrl(url), { capital: true })} ${i + 2}`}>
                <GitPullRequestIcon className="size-3.5 shrink-0 text-muted" />
                <LinkField
                  label={`${changeNoun(forgeOfUrl(url), { capital: true })} ${i + 2}`}
                  value={url}
                  readOnly={readOnly}
                  onSave={(next) =>
                    save({
                      pullRequests: pulls.flatMap((u, at) => {
                        if (at !== i + 1) return [u];
                        return next ? [next] : [];
                      }),
                    })
                  }
                />
              </Property>
            ))}
            {pull && <CiChecks pull={pull} ready={mergeReady(task, pull, project)} />}
            <Property label="Issue">
              <RecordIcon className="size-3.5 shrink-0 text-muted" />
              <LinkField label="Issue" value={task.issue} readOnly={readOnly} onSave={(issue) => save({ issue })} />
            </Property>
            <div className="mx-2 my-2 border-t border-border" />
            <Property label="Created">
              <span className="px-1.5 text-[13px] text-muted">{new Date(task.createdAt).toLocaleDateString()}</span>
            </Property>
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** A row of the properties column: a label above its value. */
export function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md px-2 py-1.5">
      <span className="text-xs text-faint">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">{children}</div>
    </div>
  );
}

/** A select that reads as plain text until hovered. */
export function PropertySelect({
  label,
  value,
  empty = false,
  onChange,
  children,
}: {
  label: string;
  value: string;
  empty?: boolean;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`h-7 min-w-0 flex-1 cursor-pointer appearance-none truncate rounded px-1.5 text-[13px] outline-none hover:bg-hover focus-visible:bg-hover ${empty ? 'text-muted' : 'text-foreground'}`}
    >
      {children}
    </select>
  );
}

/**
 * Who works on the task, people and bots alike: a face and a name each, removable; the picker adds the user, the
 * project's people and bots, the repositories' committers, or someone new by name.
 */
function AssigneesField({ project, task, actions }: { project: Project; task: Task; actions: ProjectActions }) {
  const { openMenu } = useOverlay();
  const assigned = useTaskAssignees(project, task);
  // The sub-tasks' people count for the task, as their hours do; they are changed on the sub-tasks.
  const own = assigned.filter((a) => !a.fromSubTasks);
  const fromSubTasks = assigned.filter((a) => a.fromSubTasks);
  const everyone = useEveryone(project);
  const committers = useRepoPeople(project);
  const [naming, setNaming] = useState(false);
  const ids = task.assignees ?? [];
  const set = (assignees: string[]) => void actions.updateTask(project.id, task.id, { ...taskFields(task), assignees });
  const toggle = (id: string) => set(ids.includes(id) ? ids.filter((a) => a !== id) : [...ids, id]);
  const add = (person: NewPerson) =>
    void optimistic({
      call: () => api.assignPerson(project.id, task.id, person),
      commit: actions.replace,
      error: 'Couldn’t assign the person',
    });

  function pick(event: React.MouseEvent) {
    openMenu(
      event,
      assigneeItems({
        everyone,
        committers,
        isOn: (id) => ids.includes(id),
        onToggle: toggle,
        onGitHub: (p) => add({ name: p.name ?? p.login, login: p.login, avatarUrl: p.avatarUrl }),
        onSomeoneElse: () => setNaming(true),
      }),
    );
  }

  return (
    <div className="flex flex-col gap-0.5 rounded-md px-2 py-1.5">
      <span className="text-xs text-faint">Assignees</span>
      {own.length > 0 && (
        <ul className="flex flex-col">
          {own.map((a) => (
            <li key={a.id} className="group/assignee flex h-7 items-center gap-2 rounded px-1.5 hover:bg-hover">
              <AssigneeAvatar assignee={a} size={18} />
              <span className="min-w-0 flex-1 truncate text-[13px]">{a.name}</span>
              <button
                type="button"
                aria-label={`Remove ${a.name}`}
                onClick={() => toggle(a.id)}
                className="grid size-5 place-items-center rounded text-muted opacity-0 group-hover/assignee:opacity-100 hover:bg-active hover:text-foreground focus-visible:opacity-100"
              >
                <XIcon className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {fromSubTasks.length > 0 && <span className="px-1.5 pt-1 text-[11px] text-faint">From sub-tasks</span>}
      {fromSubTasks.length > 0 && (
        <ul aria-label="From sub-tasks" className="flex flex-col">
          {fromSubTasks.map((a) => (
            <li key={a.id} className="flex h-7 items-center gap-2 px-1.5 text-muted" title="Assigned to a sub-task">
              <span className="flex opacity-60">
                <AssigneeAvatar assignee={a} size={18} />
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px]">{a.name}</span>
            </li>
          ))}
        </ul>
      )}
      {naming ? (
        <input
          autoFocus
          aria-label="Name"
          placeholder="Their name"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setNaming(false);
            } else if (e.key === 'Enter') {
              const name = e.currentTarget.value.trim();
              if (name) add({ name });
              setNaming(false);
            }
          }}
          onBlur={() => setNaming(false)}
          className="h-7 min-w-0 rounded bg-hover px-1.5 text-[13px] outline-none placeholder:text-muted"
        />
      ) : (
        <button
          type="button"
          onClick={pick}
          className="flex h-7 items-center gap-2 rounded px-1.5 text-left text-[13px] text-muted outline-none hover:bg-hover hover:text-foreground focus-visible:bg-hover"
        >
          <UserPlusIcon className="size-3.5 shrink-0" />
          {assigned.length ? 'Add someone' : 'Assign'}
        </button>
      )}
    </div>
  );
}

/** The version: any name, the ones other tasks use offered as you type. */
function VersionField({
  value,
  versions,
  onSave,
}: {
  value: string | null;
  versions: string[];
  /** Resolves to false when the save is refused: the field shows the version again. */
  onSave: (version: string | null) => Promise<boolean>;
}) {
  return (
    <>
      <input
        key={value ?? ''}
        aria-label="Version"
        list="ava-task-versions"
        defaultValue={value ?? ''}
        placeholder="No version"
        onBlur={(e) => {
          const input = e.currentTarget;
          const next = input.value.trim() || null;
          if (next === value) return;
          void onSave(next).then((saved) => {
            if (!saved) input.value = value ?? '';
          });
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="h-7 min-w-0 flex-1 truncate rounded bg-transparent px-1.5 text-[13px] outline-none placeholder:text-muted hover:bg-hover focus:bg-hover"
      />
      <datalist id="ava-task-versions">
        {versions.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
    </>
  );
}

/** The title, edited in place; saved on Enter or when leaving it. */
function TitleField({
  task,
  readOnly,
  onSave,
}: {
  task: Task;
  readOnly: boolean;
  /** Resolves to false when the save is refused: the title shows as it was. */
  onSave: (title: string) => Promise<boolean>;
}) {
  const [title, setTitle] = useState(task.title);
  // A title changed elsewhere (a teammate, an agent) replaces the one shown.
  const [shown, setShown] = useState(task.title);
  if (shown !== task.title) {
    setShown(task.title);
    setTitle(task.title);
  }

  function commit(event?: FormEvent) {
    event?.preventDefault();
    if (title.trim() === '') setTitle(task.title);
    else if (title.trim() !== task.title) {
      void onSave(title).then((saved) => {
        if (!saved) setTitle(task.title);
      });
    }
  }

  return (
    <form onSubmit={commit}>
      <input
        aria-label="Task title"
        readOnly={readOnly}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => commit()}
        className="w-full bg-transparent text-2xl font-semibold tracking-[-0.015em] focus:outline-none focus-visible:outline-none"
      />
    </form>
  );
}

/** A link of the task: an address saved as the field loses focus, and a button to open it. */
function LinkField({
  label,
  value,
  readOnly,
  onSave,
}: {
  label: string;
  value: string | null;
  readOnly: boolean;
  /** Resolves to false when the save is refused: the field shows the address again. */
  onSave: (url: string | null) => Promise<boolean>;
}) {
  return (
    <span className="flex items-center gap-1">
      <input
        key={value ?? ''}
        aria-label={label}
        defaultValue={value ?? ''}
        readOnly={readOnly}
        placeholder={readOnly ? '' : 'https://…'}
        onBlur={(e) => {
          const input = e.currentTarget;
          const next = input.value.trim() || null;
          if (next === value) return;
          void onSave(next).then((saved) => {
            if (!saved) input.value = value ?? '';
          });
        }}
        className="h-7 min-w-0 flex-1 truncate rounded px-1.5 text-[13px] outline-none placeholder:text-faint hover:bg-hover focus:bg-hover"
      />
      {value && (
        <IconButton label={`Open the ${label.toLowerCase()}`} onClick={() => void openUrl(value)}>
          <ArrowSquareOutIcon className="size-3.5" />
        </IconButton>
      )}
    </span>
  );
}

/** The sessions working on the task: their branch, and their changes. */
function TaskSessions({ project, taskId }: { project: Project; taskId: string }) {
  const [data, setData] = useState<ProjectSessions | null>(() => peek(`sessions:${project.id}`));
  useEffect(() => {
    void api.projectSessions(project.id).then(setData, () => {});
  }, [project.id]);
  const sessions = (data?.sessions ?? []).filter((s) => s.taskId === taskId);
  if (sessions.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium">Sessions</h3>
      <ul className="flex flex-col gap-1">
        {sessions.map((s) => (
          <li key={s.path} className="flex items-center gap-2 text-[13px]">
            <GitBranchIcon className="size-3.5 shrink-0 text-faint" />
            <span className="truncate">{s.name}</span>
            <span className="truncate font-mono text-xs text-muted">{s.branch}</span>
            {/* A multi-repo session: its repositories. */}
            {s.members && s.members.length > 0 && (
              <span className="truncate text-xs text-faint">{s.members.map((m) => m.name).join(', ')}</span>
            )}
            {s.changes > 0 && <span className="ml-auto text-xs text-warning">{s.changes} changes</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** On a shared board: who works on the task, and a way to free it (one's own, or taken over from someone). */
function ClaimBar({ project, taskId }: { project: Project; taskId: string }) {
  const shared = useSharedContext();
  const claim = useClaim(taskId);
  const [busy, setBusy] = useState(false);
  if (!claim || !shared) return null;
  const mine = claim.login === shared.login;
  // Offline, the server would not hear it.
  const writer = shared.online && (shared.role === 'owner' || shared.role === 'member');

  async function release() {
    setBusy(true);
    await optimistic({
      call: () => api.forceRelease(project.id, taskId),
      commit: () => refreshShared(project.id),
      error: mine ? 'Couldn’t release the task' : 'Couldn’t take over the task',
    });
    setBusy(false);
  }
  return (
    <div className="-mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control bg-plate-2 px-3 py-2">
      <ClaimChip claim={claim} />
      <span className="text-xs text-faint">since {formatAgo(claim.at / 1000)}</span>
      {writer && (
        <Button
          variant="ghost"
          className="ml-auto"
          disabled={busy}
          title={mine ? undefined : 'Frees the task so you, or your agent, can take it.'}
          onClick={() => void release()}
        >
          {mine ? 'Release' : 'Take over'}
        </Button>
      )}
    </div>
  );
}
