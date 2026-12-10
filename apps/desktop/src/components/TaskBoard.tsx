import {
  Archive,
  Ban,
  Box,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleDot,
  Columns3,
  Ellipsis,
  Gauge,
  GitBranch,
  GitPullRequest,
  Hash,
  Keyboard,
  Layers,
  List,
  ListChecks,
  ListFilter,
  Plus,
  Rows3,
  Search,
  SignalHigh,
  Shapes,
  Tag,
  Timer,
  User,
  X,
} from 'lucide-react';
import {
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  type Project,
  type SharedClaim,
  type Task,
  type TaskFilter,
  type TaskGroupBy,
  type TaskStatus,
  type TaskView,
  api,
} from '@/lib/api';
import { SharedContext, claimLabel, readOnlyOf, useClaim, useReadOnly, useShared } from '@/lib/shared';
import {
  ESTIMATES,
  PRIORITIES,
  STATUSES,
  TASK_TYPES,
  checklist,
  dueLabel,
  estimateOf,
  estimateTotal,
  filterCount,
  formatDuration,
  keyOf,
  matches,
  progress,
  servicesOf,
  shownServices,
  subTasks,
  taskFields,
  typeOf,
  versionsOf,
  wipLimit,
} from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import { useBots } from '@/lib/workforce';

import {
  AssigneesProvider,
  AvatarStack,
  assigneeItems,
  useAssigneeOf,
  useEveryone,
  useTaskAssignees,
} from './Assignees';
import { GitHubMark } from './GitHubMark';
import { LoginAvatar } from './LoginAvatar';
import { type MenuItem, useOverlay } from './Overlay';
import { PriorityIcon } from './PriorityIcon';
import { StatusIcon, statusColor } from './StatusIcon';
import { type TabOption, Tabs } from './Tabs';
import { TagChip, tagsOf } from './TaskActivity';
import { openBlockers } from './TaskLinks';
import { BulkBar, type Group, TaskList, groupsOf } from './TaskList';
import { TaskModal } from './TaskModal';
import { TaskTypeIcon } from './TaskTypeIcon';
import { Button, IconButton, Input } from './ui';

type Props = { project: Project; actions: ProjectActions };

/** Where a dragged card would land: before `beforeId`, or last in the column of a lane. */
type Drop = { status: TaskStatus; beforeId: string | null; lane: string };

/** What a view shows: saved views keep it, the default one starts empty. */
type Draft = { layout: TaskView['layout']; filter: TaskFilter; groupBy: TaskGroupBy };

const LAYOUTS: TabOption<TaskView['layout']>[] = [
  { id: 'board', label: 'Board', icon: Columns3 },
  { id: 'list', label: 'List', icon: List },
];

const GROUPS: { id: TaskGroupBy; label: string }[] = [
  { id: 'status', label: 'Status' },
  { id: 'type', label: 'Type' },
  { id: 'priority', label: 'Priority' },
  { id: 'version', label: 'Version' },
  { id: 'service', label: 'Service' },
  { id: 'tag', label: 'Tag' },
  { id: 'member', label: 'Assignee' },
];

const draftOf = (view: TaskView | null, layout: TaskView['layout']): Draft =>
  view
    ? { layout: view.layout, filter: view.filter, groupBy: view.groupBy ?? 'status' }
    : { layout, filter: {}, groupBy: 'status' };

/**
 * The project's tasks: a kanban or a list, filtered, in views saved with the project. The open task shows in a modal.
 */
export function TaskBoard({ project, actions }: Props) {
  const shared = useShared(project);
  const readOnly = readOnlyOf(project, shared);
  return (
    <SharedContext value={{ state: shared, readOnly }}>
      <AssigneesProvider project={project}>
        <Board project={project} actions={actions} />
      </AssigneesProvider>
    </SharedContext>
  );
}

function Board({ project, actions }: Props) {
  // Loads the bots once for the cards' assignees (they read them from the cache).
  useBots();
  const readOnly = useReadOnly();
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
  const boardTasks = project.tasks.filter((t) => t.parentId === null && matches(project, t, draft.filter));

  // Status is the columns themselves; any other grouping stacks lanes of columns.
  const nameOf = useAssigneeOf(project);
  const everyone = useEveryone(project);
  const lanes: Group[] | null =
    draft.groupBy === 'status' ? null : groupsOf(project, boardTasks, draft.groupBy, nameOf);
  const laned = (lanes?.length ?? 0) > 0;
  const single: Group = { id: 'all', label: '', icon: null, tasks: boardTasks, add: {} };
  const laneList: Group[] = lanes?.length ? lanes : [single];
  const [closedLanes, setClosedLanes] = useState<Set<string>>(new Set());
  // The cards in the order the arrow keys walk them: lane by lane, column by column, top to bottom.
  const cells = laneList.flatMap((lane) =>
    closedLanes.has(lane.id)
      ? []
      : STATUSES.map((s) => ({
          lane: lane.id,
          ids: lane.tasks.filter((t) => t.status === s.id).map((t) => t.id),
        })),
  );
  const order = cells.flatMap((c) => c.ids);

  // Cards picked for a change to all of them, and the one the keys are on.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState<string | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const pickedTasks = project.tasks.filter((t) => picked.has(t.id));
  const pick = (id: string) =>
    setPicked((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  function clickCard(task: Task, event: MouseEvent) {
    const from = cursor;
    setCursor(task.id);
    if (event.metaKey || event.ctrlKey) return pick(task.id);
    if (event.shiftKey && from) {
      const [a, b] = [order.indexOf(from), order.indexOf(task.id)];
      if (a >= 0 && b >= 0) {
        setPicked(new Set(order.slice(Math.min(a, b), Math.max(a, b) + 1)));
        return;
      }
    }
    setOpenId(task.id);
  }

  // Keeps the keyboard's card in view.
  useEffect(() => {
    if (!cursor) return;
    region.current
      ?.querySelector(`[data-task-id="${cursor}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [cursor]);

  const { openMenuAt } = useOverlay();

  function onKeyDown(event: KeyboardEvent) {
    const target = event.target;
    if (open) return;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const key = event.key;
    if (event.metaKey || event.ctrlKey) {
      if (key === 'c' && !window.getSelection()?.toString()) {
        const tasks = pickedTasks.length ? pickedTasks : project.tasks.filter((t) => t.id === cursor);
        if (tasks.length === 0) return;
        event.preventDefault();
        void navigator.clipboard.writeText(tasks.map((t) => keyOf(project, t)).join('\n'));
      }
      return;
    }
    if (event.altKey) return;
    if (key === 'Escape') {
      if (picked.size === 0 && !cursor) return;
      event.preventDefault();
      setPicked(new Set());
      setCursor(null);
      return;
    }
    const step = {
      ArrowLeft: 'left',
      h: 'left',
      ArrowRight: 'right',
      l: 'right',
      ArrowUp: 'up',
      k: 'up',
      ArrowDown: 'down',
      j: 'down',
    }[key];
    if (step) {
      event.preventDefault();
      const at = cells.findIndex((c) => cursor && c.ids.includes(cursor));
      if (at < 0) return setCursor(order[0] ?? null);
      const cell = cells[at];
      const row = cursor ? (cell?.ids.indexOf(cursor) ?? 0) : 0;
      if (step === 'up' || step === 'down') {
        const next = cell?.ids[row + (step === 'up' ? -1 : 1)];
        if (next) setCursor(next);
        return;
      }
      // Sideways: the next column of the lane that has cards, at the same height or the last card.
      const dir = step === 'left' ? -1 : 1;
      for (let i = at + dir; cells[i]?.lane === cell?.lane; i += dir) {
        const ids = cells[i]?.ids ?? [];
        if (ids.length) return setCursor(ids[Math.min(row, ids.length - 1)] ?? null);
      }
      return;
    }
    const current = project.tasks.find((t) => t.id === cursor);
    if (!current) return;
    const targets = pickedTasks.length ? pickedTasks : [current];
    const apply = (changes: Partial<Task>) => async () => {
      for (const task of targets) await actions.updateTask(project.id, task.id, { ...taskFields(task), ...changes });
    };
    const menu = (items: MenuItem[]) => {
      event.preventDefault();
      const box = (
        region.current?.querySelector(`[data-task-id="${current.id}"]`) ?? region.current
      )?.getBoundingClientRect();
      if (box) openMenuAt(box.left + 24, box.top + 24, items);
    };
    if (key === 'Enter') {
      event.preventDefault();
      setOpenId(current.id);
    } else if (key === 'x') {
      event.preventDefault();
      pick(current.id);
    } else if (key === 's') {
      menu(
        STATUSES.map((s) => ({
          label: s.label,
          checked: targets.every((t) => t.status === s.id),
          onSelect: () => void apply({ status: s.id })(),
        })),
      );
    } else if (key === 'p') {
      menu([
        ...PRIORITIES.map((p) => ({
          label: p.label,
          checked: targets.every((t) => t.priority === p.id),
          onSelect: () => void apply({ priority: p.id })(),
        })),
        'separator',
        { label: 'No priority', onSelect: () => void apply({ priority: null })() },
      ]);
    } else if (key === 'e') {
      menu(estimateItems((estimateMinutes) => void apply({ estimateMinutes })()));
    } else if (key === 't') {
      menu(
        TASK_TYPES.map((t) => ({
          label: t.label,
          checked: targets.every((task) => typeOf(task) === t.id),
          onSelect: () => void apply({ type: t.id })(),
        })),
      );
    } else if (key === 'a') {
      // On all the targets: added to those without, or taken off all when every one has it.
      const on = (id: string) => targets.every((t) => t.assignees?.includes(id));
      menu([
        ...assigneeItems({
          everyone,
          committers: [],
          isOn: on,
          onToggle: (id) =>
            void (async () => {
              const off = on(id);
              for (const task of targets) {
                const ids = task.assignees ?? [];
                const assignees = off ? ids.filter((a) => a !== id) : [...new Set([...ids, id])];
                await actions.updateTask(project.id, task.id, { ...taskFields(task), assignees });
              }
            })(),
        }),
        'separator',
        { label: 'No one', onSelect: () => void apply({ assignees: [] })() },
      ]);
    }
  }

  function endDrag() {
    setDragId(null);
    setDrop(null);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    const task = project.tasks.find((t) => t.id === dragId);
    if (task && drop && drop.beforeId !== task.id && !readOnly) {
      const set = laneList.find((l) => l.id === drop.lane)?.set;
      void (async () => {
        await actions.moveTask(project.id, task.id, drop.status, drop.beforeId);
        // A lane stands for a value of its field: dropping in it gives the card that value. An assignee's lane puts
        // them first, the others staying on the task.
        const lead = set?.assignees?.[0];
        const changes = set?.assignees
          ? { assignees: lead ? [lead, ...(task.assignees ?? []).filter((a) => a !== lead)] : [] }
          : set;
        if (
          changes &&
          ((['priority', 'version', 'type'] as const).some(
            (k) => k in changes && (task[k] ?? null) !== (changes[k] ?? null),
          ) ||
            (changes.assignees && changes.assignees.join() !== (task.assignees ?? []).join()))
        ) {
          await actions.updateTask(project.id, task.id, { ...taskFields(task), ...changes, status: drop.status });
        }
      })();
    }
    endDrag();
  }

  const columnOf = (lane: Group, status: (typeof STATUSES)[number]) => (
    <Column
      key={status.id}
      project={project}
      actions={actions}
      lane={lane.id}
      status={status.id}
      label={status.label}
      tasks={lane.tasks.filter((t) => t.status === status.id)}
      openId={openId}
      dragId={dragId}
      drop={drop?.status === status.id && drop.lane === lane.id ? drop : null}
      picked={picked}
      cursor={cursor}
      onOpen={setOpenId}
      onCardClick={clickCard}
      onDragStart={setDragId}
      onDragOver={setDrop}
      onDrop={onDrop}
      onDragEnd={endDrag}
    />
  );

  return (
    <>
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
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={region}
              tabIndex={-1}
              onKeyDown={onKeyDown}
              className={`flex min-h-0 min-w-0 flex-1 outline-none ${laned ? 'flex-col gap-4 overflow-auto' : 'gap-3 overflow-x-auto'} p-3`}
            >
              {laned
                ? laneList.map((lane) => (
                    <section
                      key={lane.id}
                      aria-label={lane.label || 'Tasks'}
                      className="flex w-max min-w-full flex-col gap-2"
                    >
                      <h2 className="sticky left-0 flex w-fit items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={closedLanes.has(lane.id) ? `Show ${lane.label}` : `Hide ${lane.label}`}
                          onClick={() =>
                            setClosedLanes((set) => {
                              const next = new Set(set);
                              if (next.has(lane.id)) next.delete(lane.id);
                              else next.add(lane.id);
                              return next;
                            })
                          }
                          className="flex h-7 items-center gap-1.5 rounded-md pr-2 pl-1 text-[13px] font-medium hover:bg-hover"
                        >
                          {closedLanes.has(lane.id) ? (
                            <ChevronRight className="size-4 text-muted" />
                          ) : (
                            <ChevronDown className="size-4 text-muted" />
                          )}
                          {lane.icon}
                          {lane.label}
                          <span className="font-normal text-muted tabular-nums">{lane.tasks.length}</span>
                          {estimateTotal(lane.tasks, project.tasks) !== null && (
                            <span className="font-normal text-muted tabular-nums">
                              · {formatDuration(estimateTotal(lane.tasks, project.tasks) ?? 0)}
                            </span>
                          )}
                        </button>
                      </h2>
                      {!closedLanes.has(lane.id) && (
                        <div className="flex gap-3">{STATUSES.map((s) => columnOf(lane, s))}</div>
                      )}
                    </section>
                  ))
                : STATUSES.map((s) => columnOf(single, s))}
            </div>
            {pickedTasks.length > 0 && (
              <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
                <div className="pointer-events-auto">
                  <BulkBar
                    project={project}
                    actions={actions}
                    tasks={pickedTasks}
                    onDone={() => setPicked(new Set())}
                  />
                </div>
              </div>
            )}
          </div>
        )}
        {open && (
          <TaskModal
            key={open.id}
            project={project}
            task={open}
            actions={actions}
            onOpen={setOpenId}
            onClose={() => {
              setOpenId(null);
              region.current?.focus({ preventScroll: true });
            }}
          />
        )}
      </div>
    </>
  );
}

/** The estimates a task can be given, as menu items, in minutes. */
export function estimateItems(onPick: (estimate: number | null) => void): MenuItem[] {
  return [
    ...ESTIMATES.map((n) => ({ label: formatDuration(n), onSelect: () => onPick(n) })),
    'separator',
    { label: 'No estimate', onSelect: () => onPick(null) },
  ];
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
  const tags = tagsOf(project.tasks);
  const everyone = useEveryone(project);
  const nameOf = useAssigneeOf(project);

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
        label: 'Type',
        icon: Shapes,
        submenu: TASK_TYPES.map((t) => ({
          label: t.label,
          mark: <TaskTypeIcon type={t.id} />,
          checked: has('types', t.id),
          onSelect: () => toggle('types', t.id),
        })),
      },
      {
        label: 'Assignee',
        icon: User,
        submenu: [
          ...assigneeItems({
            everyone,
            committers: [],
            isOn: (id) => has('members', id),
            onToggle: (id) => toggle('members', id),
          }),
          'separator' as const,
          { label: 'No one', checked: has('members', 'none'), onSelect: () => toggle('members', 'none') },
        ],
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
        label: 'Tag',
        icon: Hash,
        submenu: [
          ...tags.map((t) => ({ label: t, checked: has('tags', t), onSelect: () => toggle('tags', t) })),
          ...(tags.length ? ['separator' as const] : []),
          { label: 'No tag', checked: has('tags', 'none'), onSelect: () => toggle('tags', 'none') },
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

  function helpMenu(event: MouseEvent) {
    const row = (label: string, shortcut: string) => ({ label, shortcut });
    openMenu(event, [
      row('Move between cards', '← ↑ ↓ →'),
      row('Or, as in Vim', 'h j k l'),
      row('Open the card', '↵'),
      row('Select the card', 'x'),
      row('Select with the pointer', '⌘ click'),
      row('Select a range', '⇧ click'),
      'separator',
      row('Status', 's'),
      row('Priority', 'p'),
      row('Type', 't'),
      row('Estimate', 'e'),
      row('Assignees', 'a'),
      'separator',
      row('Copy the key', '⌘C'),
      row('Clear the selection', 'Esc'),
    ]);
  }

  const chips = chipsOf(
    filter,
    project,
    (id) => nameOf(id)?.name ?? 'Someone',
    toggle,
    (archived) => onChange({ filter: { ...filter, archived } }),
  );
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
          {draft.layout === 'board' && (
            <IconButton label="Keyboard shortcuts" onClick={helpMenu}>
              <Keyboard className="size-4" />
            </IconButton>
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
  nameOf: (id: string) => string,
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
    ...(filter.types ?? []).map((t) => chip('types', 'Type', t, TASK_TYPES.find((x) => x.id === t)?.label ?? t)),
    ...(filter.priorities ?? []).map((p) =>
      chip('priorities', 'Priority', p, PRIORITIES.find((x) => x.id === p)?.label ?? 'None'),
    ),
    ...(filter.versions ?? []).map((v) => chip('versions', 'Version', v, v === 'none' ? 'None' : v)),
    ...(filter.services ?? []).map((s) =>
      chip('services', 'Service', s, project.services.find((x) => x.id === s)?.name ?? 'None'),
    ),
    ...(filter.tags ?? []).map((t) => chip('tags', 'Tag', t, t === 'none' ? 'None' : t)),
    ...(filter.members ?? []).map((m) => chip('members', 'Assignee', m, m === 'none' ? 'No one' : nameOf(m))),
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
  /** The lane the column is in (`all` when the board has none). */
  lane: string;
  picked: Set<string>;
  cursor: string | null;
  onCardClick: (task: Task, event: MouseEvent) => void;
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

function Column({
  project,
  actions,
  lane,
  status,
  label,
  tasks,
  openId,
  dragId,
  drop,
  picked,
  cursor,
  onCardClick,
  ...handlers
}: ColumnProps) {
  const list = useRef<HTMLUListElement>(null);
  const [adding, setAdding] = useState(false);
  const { openMenu, confirm } = useOverlay();
  const readOnly = useReadOnly();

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
    if (drop?.beforeId !== beforeId) handlers.onDragOver({ status, beforeId, lane });
  }

  const statusItems = (task: Task): MenuItem[] => [
    ...STATUSES.map((option) => ({
      label: option.label,
      checked: task.status === option.id,
      onSelect: () => void actions.updateTask(project.id, task.id, { ...taskFields(task), status: option.id }),
    })),
    'separator',
  ];
  const endItems = (task: Task): MenuItem[] => [
    'separator',
    {
      label: task.archived ? 'Restore' : 'Archive',
      onSelect: () => void actions.updateTask(project.id, task.id, { ...taskFields(task), archived: !task.archived }),
    },
    { label: 'Delete task…', danger: true, onSelect: () => void deleteTask(task) },
  ];

  const indicator = <li aria-hidden="true" className="h-0.5 rounded-full bg-accent" />;

  // The limit counts the whole column, whatever the filters hide.
  const limit = wipLimit(project, status);
  const total = project.tasks.filter((t) => t.status === status && t.parentId === null && !t.archived).length;
  const over = limit !== null && total > limit && tasks.length > 0;
  function limitMenu(event: MouseEvent) {
    const raw = project.settings?.['board.wipLimits'];
    const limits: Record<string, unknown> = raw && typeof raw === 'object' ? { ...raw } : {};
    const set = (n: number | null) => {
      if (n === null) delete limits[status];
      else limits[status] = n;
      void api
        .setProjectSetting(project.id, 'board.wipLimits', Object.keys(limits).length ? limits : null)
        .catch(() => {});
    };
    openMenu(event, [
      {
        label: 'WIP limit',
        icon: Gauge,
        hint: limit === null ? 'None' : String(limit),
        submenu: [
          { label: 'No limit', checked: limit === null, onSelect: () => set(null) },
          ...Array.from({ length: 10 }, (_, i) => ({
            label: String(i + 1),
            checked: limit === i + 1,
            onSelect: () => set(i + 1),
          })),
        ],
      },
    ]);
  }

  return (
    <section
      aria-label={label}
      onDragOver={dragOver}
      onDrop={handlers.onDrop}
      className="flex w-68 shrink-0 flex-col rounded-lg bg-window"
    >
      <h2 onContextMenu={limitMenu} className="group/column flex h-10 shrink-0 items-center gap-2 px-3">
        <StatusIcon status={status} className={statusColor(status)} />
        <span className="font-medium">{label}</span>
        <span
          className={`tabular-nums ${over ? 'text-warning' : 'text-muted'}`}
          title={over ? `Over its limit of ${limit}` : undefined}
        >
          {limit === null || lane !== 'all' ? tasks.length : `${total}/${limit}`}
        </span>
        {estimateTotal(tasks, project.tasks) !== null && (
          <span className="text-muted tabular-nums" title="Estimated, with the sub-tasks">
            · {formatDuration(estimateTotal(tasks, project.tasks) ?? 0)}
          </span>
        )}
        <button
          type="button"
          aria-label={`${label} column options`}
          onClick={limitMenu}
          className="ml-auto grid size-6 place-items-center rounded text-muted opacity-0 group-hover/column:opacity-100 hover:bg-hover hover:text-foreground focus-visible:opacity-100"
        >
          <Ellipsis className="size-4" />
        </button>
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
                picked={picked.has(task.id)}
                focused={task.id === cursor}
                dragging={task.id === dragId}
                onOpen={(event) => onCardClick(task, event)}
                readOnly={readOnly}
                onContextMenu={(e) =>
                  openMenu(e, [
                    { label: 'Open', onSelect: () => handlers.onOpen(task.id) },
                    'separator',
                    ...(readOnly ? [] : statusItems(task)),
                    'separator',
                    { label: 'Copy key', onSelect: () => void navigator.clipboard.writeText(keyOf(project, task)) },
                    { label: 'Copy title', onSelect: () => void navigator.clipboard.writeText(task.title) },
                    ...(readOnly ? [] : endItems(task)),
                  ])
                }
                onDragStart={() => handlers.onDragStart(task.id)}
                onDragEnd={handlers.onDragEnd}
              />
            </li>
          ))}
          {drop && drop.beforeId === null && indicator}
        </ul>
        {!readOnly &&
          (adding ? (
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
          ))}
      </div>
    </section>
  );
}

type CardProps = {
  project: Project;
  task: Task;
  selected: boolean;
  /** In the selection, for a change to several cards at once. */
  picked: boolean;
  /** The card the keyboard is on. */
  focused: boolean;
  dragging: boolean;
  onOpen: (event: MouseEvent) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onContextMenu: (event: MouseEvent) => void;
  /** A shared board that takes no change: the card does not drag. */
  readOnly: boolean;
};

function Card({
  project,
  task,
  selected,
  picked,
  focused,
  dragging,
  readOnly,
  onOpen,
  onDragStart,
  onDragEnd,
  onContextMenu,
}: CardProps) {
  const services = servicesOf(project, task);
  const service = services[0];
  const people = useTaskAssignees(project, task);
  const { done, total } = progress(project.tasks, task.id);
  const estimate = estimateOf(project.tasks, task).total;
  const due = dueLabel(task);
  const list = checklist(task.description);
  let edge = 'border-border';
  if (selected || picked) edge = 'border-accent';
  else if (focused) edge = 'border-border-strong';
  const waiting = task.status === 'done' ? [] : openBlockers(project.tasks, task);
  const claim = useClaim(task.id);

  return (
    <button
      type="button"
      draggable={!readOnly}
      onClick={onOpen}
      onContextMenu={onContextMenu}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', task.title);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      aria-pressed={selected || picked}
      className={`flex w-full flex-col gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors duration-100 hover:border-border-strong ${picked ? 'bg-accent/8' : 'bg-panel'} ${edge} ${focused ? 'ring-1 ring-border-strong' : ''} ${dragging ? 'opacity-40' : ''}`}
    >
      <span className="flex items-start gap-2">
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5">
          <TaskTypeIcon type={typeOf(task)} />
          {task.priority && <PriorityIcon priority={task.priority} className="text-muted" />}
        </span>
        <span className={`line-clamp-3 min-w-0 flex-1 ${task.status === 'done' ? 'text-muted' : ''}`}>
          {task.title}
        </span>
        {task.number ? (
          <span className="mt-0.5 shrink-0 font-mono text-[11px] text-muted">{keyOf(project, task)}</span>
        ) : null}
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
      {claim && <ClaimChip claim={claim} />}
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
        estimate ||
        list.total > 0 ||
        due ||
        people.length > 0) && (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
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
          {estimate ? (
            <span
              className="flex shrink-0 items-center gap-1 tabular-nums"
              title={total > 0 ? 'Estimated, with the sub-tasks' : 'Estimated'}
            >
              <Timer className="size-3.5" />
              {formatDuration(estimate)}
            </span>
          ) : null}
          {list.total > 0 && (
            <span
              className={`flex shrink-0 items-center gap-1 tabular-nums ${list.done === list.total ? 'text-foreground' : ''}`}
              title="Checklist items done"
            >
              <ListChecks className="size-3.5" />
              {list.done}/{list.total}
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
          {people.length > 0 && (
            <span className={`flex items-center ${total > 0 ? '' : 'ml-auto'}`}>
              <AvatarStack people={people} size={18} />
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

/** Who works on a task of a shared board: "Claude · marc on feat/login"; `short` leaves the branch out. */
export function ClaimChip({ claim, short = false }: { claim: SharedClaim; short?: boolean }) {
  const label = claimLabel(claim);
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted" title={`Claimed by ${label}`}>
      <LoginAvatar login={claim.login} className="size-3.5 text-[8px]" />
      <span className="truncate">{short ? claimLabel({ ...claim, session: '' }) : label}</span>
    </span>
  );
}
