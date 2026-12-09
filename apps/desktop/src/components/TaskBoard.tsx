import {
  Archive,
  Ban,
  Box,
  CalendarDays,
  CircleDashed,
  CircleDot,
  Columns3,
  GitBranch,
  GitPullRequest,
  Layers,
  List,
  ListFilter,
  Plus,
  Rows3,
  Search,
  SignalHigh,
  Tag,
  X,
} from 'lucide-react';
import { type DragEvent, type FormEvent, type MouseEvent, useRef, useState } from 'react';

import type { Bot, Project, Task, TaskFilter, TaskGroupBy, TaskStatus, TaskView } from '@/lib/api';
import { peek } from '@/lib/cache';
import {
  PRIORITIES,
  STATUSES,
  dueLabel,
  filterCount,
  matches,
  progress,
  servicesOf,
  shownServices,
  subTasks,
  taskFields,
  versionsOf,
} from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import { botOf, useBots } from '@/lib/workforce';

import { AssigneesProvider, AvatarStack, useTaskAssignees } from './Assignees';
import { GitHubMark } from './GitHubMark';
import { useOverlay } from './Overlay';
import { PriorityIcon } from './PriorityIcon';
import { StatusIcon, statusColor } from './StatusIcon';
import { type TabOption, Tabs } from './Tabs';
import { TagChip } from './TaskActivity';
import { openBlockers } from './TaskLinks';
import { TaskList } from './TaskList';
import { TaskModal } from './TaskModal';
import { BotAvatar } from './team/BotAvatar';
import { Button, IconButton, Input } from './ui';

type Props = { project: Project; actions: ProjectActions };

/** Where a dragged card would land: before `beforeId`, or last in the column. */
type Drop = { status: TaskStatus; beforeId: string | null };

/** What a view shows: saved views keep it, the default one starts empty. */
type Draft = { layout: TaskView['layout']; filter: TaskFilter; groupBy: TaskGroupBy };

const LAYOUTS: TabOption<TaskView['layout']>[] = [
  { id: 'board', label: 'Board', icon: Columns3 },
  { id: 'list', label: 'List', icon: List },
];

const GROUPS: { id: TaskGroupBy; label: string }[] = [
  { id: 'status', label: 'Status' },
  { id: 'priority', label: 'Priority' },
  { id: 'version', label: 'Version' },
  { id: 'service', label: 'Service' },
];

const draftOf = (view: TaskView | null, layout: TaskView['layout']): Draft =>
  view
    ? { layout: view.layout, filter: view.filter, groupBy: view.groupBy ?? 'status' }
    : { layout, filter: {}, groupBy: 'status' };

/**
 * The project's tasks: a kanban or a list, filtered, in views saved with the project. The open task shows in a modal.
 */
export function TaskBoard({ project, actions }: Props) {
  // Loads the bots once for the cards' members (they read them from the cache).
  useBots();
  const [openId, setOpenId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const views = project.views ?? [];
  const viewKey = `ava.taskView.${project.id}`;
  const layoutKey = `ava.taskLayout.${project.id}`;
  const defaultLayout = (): TaskView['layout'] => (localStorage.getItem(layoutKey) === 'list' ? 'list' : 'board');
  const [viewId, setViewId] = useState<string | null>(() => localStorage.getItem(viewKey));
  const saved = views.find((v) => v.id === viewId) ?? null;
  const [draft, setDraft] = useState<Draft>(() => draftOf(saved, defaultLayout()));
  const changed = saved !== null && JSON.stringify(draftOf(saved, 'board')) !== JSON.stringify(draft);

  function select(view: TaskView | null) {
    setViewId(view?.id ?? null);
    if (view) localStorage.setItem(viewKey, view.id);
    else localStorage.removeItem(viewKey);
    setDraft(draftOf(view, defaultLayout()));
  }
  function change(next: Partial<Draft>) {
    setDraft((d) => ({ ...d, ...next }));
    if (!saved && next.layout) localStorage.setItem(layoutKey, next.layout);
  }

  const open = project.tasks.find((t) => t.id === openId) ?? null;
  const boardTasks = project.tasks.filter((t) => t.parentId === null && matches(t, draft.filter));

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
    <AssigneesProvider project={project}>
      <div className="flex min-h-0 flex-1 animate-enter flex-col">
        <Toolbar
          project={project}
          actions={actions}
          views={views}
          current={saved}
          draft={draft}
          changed={changed}
          onSelect={select}
          onChange={change}
        />
        {draft.layout === 'list' ? (
          <TaskList project={project} actions={actions} tasks={boardTasks} groupBy={draft.groupBy} onOpen={setOpenId} />
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto p-3">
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
        )}
        {open && (
          <TaskModal
            key={open.id}
            project={project}
            task={open}
            actions={actions}
            onOpen={setOpenId}
            onClose={() => setOpenId(null)}
          />
        )}
      </div>
    </AssigneesProvider>
  );
}

/** Views, search, filters, layout and grouping, above the tasks. */
function Toolbar({
  project,
  actions,
  views,
  current,
  draft,
  changed,
  onSelect,
  onChange,
}: {
  project: Project;
  actions: ProjectActions;
  views: TaskView[];
  current: TaskView | null;
  draft: Draft;
  changed: boolean;
  onSelect: (view: TaskView | null) => void;
  onChange: (next: Partial<Draft>) => void;
}) {
  const { openMenu, confirm } = useOverlay();
  const [naming, setNaming] = useState<{ id: string | null; name: string } | null>(null);
  const { filter } = draft;
  const versions = versionsOf(project.tasks);
  const services = shownServices(project.services);

  type ListKey = Exclude<keyof TaskFilter, 'text' | 'archived'>;
  const listOf = (key: ListKey): readonly string[] => filter[key] ?? [];
  const toggle = (key: ListKey, value: string) => {
    const list = listOf(key);
    const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
    onChange({ filter: { ...filter, [key]: next } });
  };
  const has = (key: ListKey, value: string) => listOf(key).includes(value);

  function filterMenu(event: MouseEvent) {
    openMenu(event, [
      {
        label: 'Status',
        icon: CircleDashed,
        submenu: STATUSES.map((s) => ({
          label: s.label,
          checked: has('statuses', s.id),
          onSelect: () => toggle('statuses', s.id),
        })),
      },
      {
        label: 'Priority',
        icon: SignalHigh,
        submenu: [
          ...PRIORITIES.map((p) => ({
            label: p.label,
            checked: has('priorities', p.id),
            onSelect: () => toggle('priorities', p.id),
          })),
          'separator' as const,
          { label: 'No priority', checked: has('priorities', 'none'), onSelect: () => toggle('priorities', 'none') },
        ],
      },
      {
        label: 'Version',
        icon: Tag,
        submenu: [
          ...versions.map((v) => ({ label: v, checked: has('versions', v), onSelect: () => toggle('versions', v) })),
          ...(versions.length ? ['separator' as const] : []),
          { label: 'No version', checked: has('versions', 'none'), onSelect: () => toggle('versions', 'none') },
        ],
      },
      {
        label: 'Service',
        icon: Box,
        submenu: [
          ...services.map((s) => ({
            label: s.name,
            checked: has('services', s.id),
            onSelect: () => toggle('services', s.id),
          })),
          ...(services.length ? ['separator' as const] : []),
          { label: 'No service', checked: has('services', 'none'), onSelect: () => toggle('services', 'none') },
        ],
      },
      {
        label: 'Links',
        icon: GitPullRequest,
        submenu: [
          {
            label: 'Has a pull request',
            checked: has('links', 'pullRequest'),
            onSelect: () => toggle('links', 'pullRequest'),
          },
          { label: 'Has an issue', checked: has('links', 'issue'), onSelect: () => toggle('links', 'issue') },
          { label: 'No link', checked: has('links', 'none'), onSelect: () => toggle('links', 'none') },
        ],
      },
      {
        label: 'Due date',
        icon: CalendarDays,
        submenu: [
          { label: 'Overdue', checked: has('dues', 'overdue'), onSelect: () => toggle('dues', 'overdue') },
          { label: 'In the next seven days', checked: has('dues', 'week'), onSelect: () => toggle('dues', 'week') },
          { label: 'No date', checked: has('dues', 'none'), onSelect: () => toggle('dues', 'none') },
        ],
      },
      'separator',
      {
        label: 'Archived tasks',
        icon: Archive,
        checked: Boolean(filter.archived),
        onSelect: () => onChange({ filter: { ...filter, archived: !filter.archived } }),
      },
      ...(filterCount(filter) > 0
        ? [
            'separator' as const,
            { label: 'Clear filters', onSelect: () => onChange({ filter: { text: filter.text } }) },
          ]
        : []),
    ]);
  }

  async function saveName(event: FormEvent) {
    event.preventDefault();
    if (!naming) return;
    const name = naming.name.trim();
    if (!name) return setNaming(null);
    const existing = views.find((v) => v.id === naming.id);
    const view: TaskView = existing ? { ...existing, name } : { id: crypto.randomUUID().slice(0, 8), name, ...draft };
    if (await actions.saveTaskView(project.id, view)) {
      setNaming(null);
      if (!existing) onSelect(view);
    }
  }

  function viewMenu(event: MouseEvent, view: TaskView) {
    event.preventDefault();
    openMenu(event, [
      { label: 'Rename', onSelect: () => setNaming({ id: view.id, name: view.name }) },
      {
        label: 'Delete view…',
        danger: true,
        onSelect: () =>
          void confirm({
            title: `Delete the view “${view.name}”?`,
            body: 'Its tasks stay; only this way of showing them goes.',
            confirmLabel: 'Delete view',
            danger: true,
          }).then((ok) => {
            if (!ok) return;
            void actions.deleteTaskView(project.id, view.id);
            if (current?.id === view.id) onSelect(null);
          }),
      },
    ]);
  }

  const chips = chipsOf(filter, project, toggle, (archived) => onChange({ filter: { ...filter, archived } }));
  const viewTab = (active: boolean) =>
    `flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors duration-100 ${
      active ? 'bg-active text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
    }`;

  return (
    <div className="flex shrink-0 flex-col border-b border-border">
      <div className="flex h-11 items-center gap-1 px-3">
        <nav aria-label="Views" className="flex min-w-0 [scrollbar-width:none] items-center gap-0.5 overflow-x-auto">
          <button type="button" onClick={() => onSelect(null)} className={viewTab(current === null)}>
            <Layers className="size-3.5" /> All tasks
          </button>
          {views.map((view) =>
            naming?.id === view.id ? (
              <ViewNameInput key={view.id} naming={naming} onName={setNaming} onSubmit={saveName} />
            ) : (
              <button
                key={view.id}
                type="button"
                onClick={() => onSelect(view)}
                onDoubleClick={() => setNaming({ id: view.id, name: view.name })}
                onContextMenu={(e) => viewMenu(e, view)}
                className={viewTab(current?.id === view.id)}
              >
                {view.layout === 'list' ? <List className="size-3.5" /> : <Columns3 className="size-3.5" />}
                {view.name}
                {current?.id === view.id && changed && <span className="size-1.5 rounded-full bg-accent" />}
              </button>
            ),
          )}
          {naming?.id === null ? (
            <ViewNameInput naming={naming} onName={setNaming} onSubmit={saveName} />
          ) : (
            <IconButton label="New view from this one" onClick={() => setNaming({ id: null, name: '' })}>
              <Plus className="size-4" />
            </IconButton>
          )}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {current && changed && (
            <>
              <Button variant="ghost" onClick={() => onSelect(current)}>
                Reset
              </Button>
              <Button onClick={() => void actions.saveTaskView(project.id, { ...current, ...draft })}>Save view</Button>
            </>
          )}
          <label className="flex h-7 w-52 items-center gap-1.5 rounded-md border border-border bg-window px-2 focus-within:border-border-strong">
            <Search className="size-3.5 shrink-0 text-muted" />
            <input
              aria-label="Search tasks"
              placeholder="Search tasks"
              value={filter.text ?? ''}
              onChange={(e) => onChange({ filter: { ...filter, text: e.target.value } })}
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
            />
          </label>
          <button
            type="button"
            onClick={filterMenu}
            className={`flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[13px] transition-colors duration-100 hover:bg-hover ${
              filterCount(filter) > 0 ? 'border-accent/50 text-foreground' : 'border-border text-muted'
            }`}
          >
            <ListFilter className="size-3.5" /> Filter
            {filterCount(filter) > 0 && (
              <span className="rounded bg-accent/15 px-1 text-xs text-accent tabular-nums">{filterCount(filter)}</span>
            )}
          </button>
          {draft.layout === 'list' && (
            <button
              type="button"
              onClick={(e) =>
                openMenu(
                  e,
                  GROUPS.map((g) => ({
                    label: g.label,
                    checked: draft.groupBy === g.id,
                    onSelect: () => onChange({ groupBy: g.id }),
                  })),
                )
              }
              className="flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-[13px] text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground"
            >
              <Rows3 className="size-3.5" /> Group: {GROUPS.find((g) => g.id === draft.groupBy)?.label}
            </button>
          )}
          <Tabs
            label="Layout"
            value={draft.layout}
            options={LAYOUTS}
            onChange={(layout) => onChange({ layout })}
            compact
          />
        </div>
      </div>
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2.5">
          {chips.map((chip) => (
            <span
              key={chip.key}
              className="flex h-6 items-center gap-1 rounded-md border border-border bg-window pr-0.5 pl-2 text-xs"
            >
              <span className="text-muted">{chip.field}</span>
              <span>{chip.label}</span>
              <button
                type="button"
                aria-label={`Remove ${chip.field} ${chip.label}`}
                onClick={chip.remove}
                className="grid size-5 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={() => onChange({ filter: { text: filter.text } })}
            className="h-6 rounded-md px-2 text-xs text-muted hover:bg-hover hover:text-foreground"
          >
            Clear
          </button>
        </div>
      )}
    </div>
  );
}

function ViewNameInput({
  naming,
  onName,
  onSubmit,
}: {
  naming: { id: string | null; name: string };
  onName: (naming: { id: string | null; name: string } | null) => void;
  onSubmit: (event: FormEvent) => void;
}) {
  return (
    <form onSubmit={onSubmit} className="shrink-0">
      <input
        autoFocus
        aria-label="View name"
        placeholder="View name"
        value={naming.name}
        onChange={(e) => onName({ ...naming, name: e.target.value })}
        onKeyDown={(e) => e.key === 'Escape' && onName(null)}
        onBlur={() => onName(null)}
        className="h-7 w-36 rounded-md border border-accent/60 bg-window px-2 text-[13px] outline-none"
      />
    </form>
  );
}

type Chip = { key: string; field: string; label: string; remove: () => void };

/** One chip per filter value, to see and remove it. */
function chipsOf(
  filter: TaskFilter,
  project: Project,
  toggle: (key: Exclude<keyof TaskFilter, 'text' | 'archived'>, value: string) => void,
  onArchived: (archived: boolean) => void,
): Chip[] {
  const chip = (
    key: Exclude<keyof TaskFilter, 'text' | 'archived'>,
    field: string,
    value: string,
    label: string,
  ): Chip => ({
    key: `${key}:${value}`,
    field,
    label,
    remove: () => toggle(key, value),
  });
  return [
    ...(filter.statuses ?? []).map((s) => chip('statuses', 'Status', s, STATUSES.find((x) => x.id === s)?.label ?? s)),
    ...(filter.priorities ?? []).map((p) =>
      chip('priorities', 'Priority', p, PRIORITIES.find((x) => x.id === p)?.label ?? 'None'),
    ),
    ...(filter.versions ?? []).map((v) => chip('versions', 'Version', v, v === 'none' ? 'None' : v)),
    ...(filter.services ?? []).map((s) =>
      chip('services', 'Service', s, project.services.find((x) => x.id === s)?.name ?? 'None'),
    ),
    ...(filter.dues ?? []).map((d) =>
      chip('dues', 'Due', d, { overdue: 'Overdue', week: 'Next 7 days', none: 'No date' }[d]),
    ),
    ...(filter.links ?? []).map((l) =>
      chip('links', 'Links', l, { pullRequest: 'Pull request', issue: 'Issue', none: 'None' }[l]),
    ),
    ...(filter.archived
      ? [{ key: 'archived', field: 'Show', label: 'Archived', remove: () => onArchived(false) }]
      : []),
  ];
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
                        void actions.updateTask(project.id, task.id, { ...taskFields(task), status: option.id }),
                    })),
                    'separator',
                    { label: 'Copy title', onSelect: () => void navigator.clipboard.writeText(task.title) },
                    'separator',
                    {
                      label: task.archived ? 'Restore' : 'Archive',
                      onSelect: () =>
                        void actions.updateTask(project.id, task.id, { ...taskFields(task), archived: !task.archived }),
                    },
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
  const services = servicesOf(project, task);
  const service = services[0];
  const people = useTaskAssignees(project.tasks, task);
  const { done, total } = progress(project.tasks, task.id);
  const due = dueLabel(task);
  const waiting = task.status === 'done' ? [] : openBlockers(project.tasks, task);
  const member = project.team?.members.find((m) => m.id === task.assignee);
  const bot = member ? botOf(project, peek<Bot[]>('workforce.bots') ?? [], member) : null;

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
      {waiting.length > 0 && (
        <span
          className="flex min-w-0 items-center gap-1.5 text-xs text-warning"
          title={`Waiting on ${waiting.map((t) => t.title).join(', ')}`}
        >
          <Ban className="size-3.5 shrink-0" />
          <span className="truncate">Blocked by {waiting[0]?.title}</span>
          {waiting.length > 1 && <span className="shrink-0">+{waiting.length - 1}</span>}
        </span>
      )}
      {task.tags && task.tags.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {task.tags.slice(0, 4).map((tag) => (
            <TagChip key={tag} tag={tag} />
          ))}
          {task.tags.length > 4 && <span className="text-[11px] text-muted">+{task.tags.length - 4}</span>}
        </span>
      )}
      {(service ||
        total > 0 ||
        task.pullRequest ||
        task.issue ||
        task.version ||
        due ||
        people.length > 0 ||
        member) && (
        <span className="flex items-center gap-3 text-xs text-muted">
          {service && (
            <span className="flex min-w-0 items-center gap-1.5">
              {service.repo?.provider === 'github' ? (
                <GitHubMark className="size-3.5 shrink-0" />
              ) : (
                <GitBranch className="size-3.5 shrink-0" />
              )}
              <span className="truncate">{service.name}</span>
              {services.length > 1 && (
                <span className="shrink-0 tabular-nums" title={services.map((s) => s.name).join(', ')}>
                  +{services.length - 1}
                </span>
              )}
            </span>
          )}
          {due && (
            <span className={`flex shrink-0 items-center gap-1 ${due.late ? 'text-danger' : ''}`}>
              <CalendarDays className="size-3.5" />
              {due.text}
            </span>
          )}
          {task.version && (
            <span className="shrink-0 rounded border border-border px-1.5 text-[11px] leading-4">{task.version}</span>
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
          {(people.length > 0 || member) && (
            <span className={`flex items-center gap-1 ${total > 0 ? '' : 'ml-auto'}`}>
              {member && (
                <span title={bot?.name ?? 'A member'}>
                  <BotAvatar bot={bot} size={18} />
                </span>
              )}
              {people.length > 0 && <AvatarStack people={people} />}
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
