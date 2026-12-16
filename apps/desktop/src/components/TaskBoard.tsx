import {
  ArchiveIcon,
  PersonSimpleRunIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowsInLineHorizontalIcon,
  CrosshairSimpleIcon,
  CalendarDotsIcon,
  CaretCircleDownIcon,
  CaretDownIcon,
  CaretRightIcon,
  CellSignalHighIcon,
  ChatIcon,
  CircleDashedIcon,
  CubeIcon,
  DotsThreeIcon,
  EyeSlashIcon,
  FunnelSimpleIcon,
  GaugeIcon,
  GitPullRequestIcon,
  HashIcon,
  KanbanIcon,
  KeyboardIcon,
  ListBulletsIcon,
  ListChecksIcon,
  MagnifyingGlassIcon,
  PaletteIcon,
  PencilSimpleIcon,
  PlusIcon,
  ProhibitIcon,
  RecordIcon,
  ShapesIcon,
  StackIcon,
  StackSimpleIcon,
  TShirtIcon,
  TagIcon,
  TrashIcon,
  TreeStructureIcon,
  TreeViewIcon,
  UserIcon,
  XIcon,
} from '@getnothing/icons';
import {
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  type CardField,
  type Project,
  type SharedClaim,
  type NewTask,
  type SubTaskMode,
  type Task,
  type TaskFilter,
  type TaskGroupBy,
  type TaskStatus,
  type TaskView,
  type WorkflowColumn,
  api,
} from '@/lib/api';
import {
  SUB_TASK_MODES,
  boardTasks as tasksOnBoard,
  focusOf,
  parentsOf,
  showsParent,
  subTaskModeOf,
  taskName,
} from '@/lib/boardTasks';
import { mergeReady, pullOfTask, pullTitle, usePulls } from '@/lib/ci';
import { ActiveProject } from '@/lib/commands';
import { changeNoun, projectForge } from '@/lib/forge';
import { optimistic } from '@/lib/optimistic';
import {
  VIA,
  optionColour,
  optionsOf,
  propertiesOf,
  propertyLabel,
  propertyOfKey,
  valuesOf,
  withValue,
} from '@/lib/properties';
import { isMergeRequestUrl, pullNoun } from '@/lib/pulls';
import { SharedContext, claimLabel, readOnlyOf, useClaim, useReadOnly, useShared } from '@/lib/shared';
import { currentSprint, openSprints, sprintsOf, sprintsOn } from '@/lib/sprints';
import type { TaskAgent } from '@/lib/taskAgents';
import {
  CATEGORIES,
  PRIORITIES,
  TASK_TYPES,
  columnOf as workflowColumn,
  columnsOf,
  dueLabel,
  isDone,
  filterCount,
  formatPoints,
  keyOf,
  ownColumn,
  pointsTotal,
  progress,
  servicesOf,
  shownColumns,
  shownServices,
  sizeOf,
  statusLabel,
  taskFields,
  typeOf,
  versionsOf,
  wipLimit,
  workProgress,
  pullsOfTask,
} from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import { OPEN_PROJECT_SETTINGS, added, saveWorkflow, shifted, withColumn } from '@/lib/workflow';
import { useBots } from '@/lib/workforce';

import {
  AssigneesProvider,
  AvatarStack,
  assigneeItems,
  useAssigneeOf,
  useEveryone,
  useTaskAssignees,
} from './Assignees';
import { CiDot } from './CiStatus';
import { LoginAvatar } from './LoginAvatar';
import { type MenuItem, useOverlay } from './Overlay';
import { PriorityIcon } from './PriorityIcon';
import { COLUMN_COLOURS, ColumnIcon } from './StatusIcon';
import { type TabOption, Tabs } from './Tabs';
import { tagDot, tagsOf } from './TaskActivity';
import {
  AgentLine,
  CHIP,
  CardDisplayContext,
  CardFieldsButton,
  DEFAULT_CARD_FIELDS,
  FocusContext,
  ProgressEdge,
  cardFieldsOf,
  sizeItems,
  useCardDisplay,
  useTaskAgents,
  useTaskMenu,
} from './TaskCardParts';
import { TaskCreate } from './TaskCreate';
import { openBlockers } from './TaskLinks';
import { BulkBar, type Group, TaskList, groupingOf, groupsOf } from './TaskList';
import { TaskModal } from './TaskModal';
import { TaskTypeIcon } from './TaskTypeIcon';
import { TitleBarSlot } from './TitleBar';
import { Button, IconButton, Input } from './ui';

type Props = { project: Project; actions: ProjectActions };

/** Where a dragged card would land: before `beforeId`, or last in the column of a lane. */
type Drop = { status: TaskStatus; beforeId: string | null; lane: string };

/** What a view shows: saved views keep it, the default one starts empty. */
type Draft = {
  layout: TaskView['layout'];
  filter: TaskFilter;
  groupBy: TaskGroupBy;
  cardFields: CardField[];
  subTasks: SubTaskMode;
};

/**
 * How the cards show sub-tasks, for the cards and columns under the board: the view's mode, the parents focused on,
 * what a card nests, which cards have theirs open, and what a nested sub-task does when clicked, dragged or menued.
 */
type Nest = {
  mode: SubTaskMode;
  focus: string[];
  subsOf: (id: string) => Task[];
  open: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
  menuOf: (task: Task) => MenuItem[];
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
};

const NestContext = createContext<Nest>({
  mode: 'hidden',
  focus: [],
  subsOf: () => [],
  open: new Set(),
  onToggle: () => {},
  onOpen: () => {},
  menuOf: () => [],
  onDragStart: () => {},
  onDragEnd: () => {},
});

const LAYOUTS: TabOption<TaskView['layout']>[] = [
  { id: 'board', label: 'Board', icon: KanbanIcon },
  { id: 'list', label: 'List', icon: ListBulletsIcon },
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

/** The groupings the board offers: its fields, then each property and its rollup. */
function groupsFor(project: Project): { id: TaskGroupBy; label: string }[] {
  return [
    ...GROUPS,
    ...propertiesOf(project).flatMap((p) => [
      { id: `property:${p.id}` as const, label: propertyLabel(p) },
      { id: `via:${p.id}` as const, label: propertyLabel(p, true) },
    ]),
  ];
}

/** The filter as the board applies it: a saved view's sprints are ignored while the project's sprints are off. */
const shownFilter = (project: Project, filter: TaskFilter): TaskFilter =>
  sprintsOn(project) ? filter : { ...filter, sprints: undefined };

/** The sprint a new task starts in: the one the board is filtered to, when it is one open sprint. */
function sprintDefault(project: Project, filter: TaskFilter): Pick<NewTask, 'sprintId'> {
  const wanted = sprintsOn(project) ? (filter.sprints ?? []) : [];
  if (wanted.length !== 1) return {};
  const id = wanted[0] === 'current' ? currentSprint(project)?.id : wanted[0];
  return openSprints(project).some((s) => s.id === id) ? { sprintId: id } : {};
}

/** What a grouping is called; a property's that went reads as Status, which the board falls back to. */
const groupLabel = (project: Project, by: TaskGroupBy): string =>
  groupsFor(project).find((g) => g.id === by)?.label ?? 'Status';

const draftOf = (
  view: TaskView | null,
  layout: TaskView['layout'],
  cardFields: CardField[] = DEFAULT_CARD_FIELDS,
  subTasks: SubTaskMode = 'hidden',
): Draft =>
  view
    ? {
        layout: view.layout,
        filter: view.filter,
        groupBy: view.groupBy ?? 'status',
        cardFields: cardFieldsOf(view.cardFields),
        subTasks: subTaskModeOf(view.subTasks),
      }
    : { layout, filter: {}, groupBy: 'status', cardFields, subTasks };

/**
 * The project's tasks: a kanban or a list, filtered, in views saved with the project. The open task shows in a modal.
 */
export function TaskBoard({
  project,
  actions,
  onOpenSession,
  newTaskRequest,
  onNewTaskTaken,
}: Props & {
  /** Opens a session's folder (null: the project's) where its agent runs. */
  onOpenSession?: (path: string | null) => void;
  /** The command palette asked for a new task: the board opens the dialog and says it took the request. */
  newTaskRequest?: boolean;
  onNewTaskTaken?: () => void;
}) {
  const shared = useShared(project);
  const readOnly = readOnlyOf(project, shared);
  return (
    <SharedContext value={{ state: shared, readOnly }}>
      <AssigneesProvider project={project}>
        <Board
          project={project}
          actions={actions}
          onOpenSession={onOpenSession}
          newTaskRequest={newTaskRequest}
          onNewTaskTaken={onNewTaskTaken}
        />
      </AssigneesProvider>
    </SharedContext>
  );
}

function Board({
  project,
  actions,
  onOpenSession,
  newTaskRequest,
  onNewTaskTaken,
}: Props & {
  onOpenSession?: (path: string | null) => void;
  newTaskRequest?: boolean;
  onNewTaskTaken?: () => void;
}) {
  // Loads the bots once for the cards' assignees (they read them from the cache).
  useBots();
  const readOnly = useReadOnly();
  const [openId, setOpenId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const views = project.views ?? [];
  const viewKey = `ava.taskView.${project.id}`;
  const layoutKey = `ava.taskLayout.${project.id}`;
  const cardsKey = `ava.taskCards.${project.id}`;
  const subTasksKey = `ava.taskSubTasks.${project.id}`;
  const defaultLayout = (): TaskView['layout'] => (localStorage.getItem(layoutKey) === 'list' ? 'list' : 'board');
  // How the default view shows sub-tasks stays on this Mac too.
  const defaultSubTasks = (): SubTaskMode => subTaskModeOf(localStorage.getItem(subTasksKey));
  // The default view's card fields stay on this Mac, as its layout does.
  const defaultCards = (): CardField[] => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(cardsKey) ?? 'null');
      return cardFieldsOf(Array.isArray(saved) ? saved.filter((f) => typeof f === 'string') : null);
    } catch {
      return DEFAULT_CARD_FIELDS;
    }
  };
  const [viewId, setViewId] = useState<string | null>(() => localStorage.getItem(viewKey));
  const saved = views.find((v) => v.id === viewId) ?? null;
  const [draft, setDraft] = useState<Draft>(() => draftOf(saved, defaultLayout(), defaultCards(), defaultSubTasks()));
  const changed = saved !== null && JSON.stringify(draftOf(saved, 'board')) !== JSON.stringify(draft);

  function select(view: TaskView | null) {
    setViewId(view?.id ?? null);
    if (view) localStorage.setItem(viewKey, view.id);
    else localStorage.removeItem(viewKey);
    setDraft(draftOf(view, defaultLayout(), defaultCards(), defaultSubTasks()));
  }
  function change(next: Partial<Draft>) {
    setDraft((d) => ({ ...d, ...next }));
    if (!saved && next.layout) localStorage.setItem(layoutKey, next.layout);
    if (!saved && next.cardFields) localStorage.setItem(cardsKey, JSON.stringify(next.cardFields));
    if (!saved && next.subTasks) localStorage.setItem(subTasksKey, next.subTasks);
  }

  // What the cards show, and the agents on each task, for the cards and the list's rows.
  const agentsOf = useTaskAgents(project);
  const fields = draft.cardFields;
  const display = useMemo(
    () => ({
      fields: new Set(fields),
      agentsOf,
      onOpenAgent: (agent: TaskAgent) => onOpenSession?.(agent.path),
    }),
    [fields, agentsOf, onOpenSession],
  );

  const open = project.tasks.find((t) => t.id === openId) ?? null;
  // The cards: the tasks without a parent, or the focused parents' sub-tasks, with theirs as the view shows them.
  const { tasks: boardTasks, subsOf } = useMemo(
    () => tasksOnBoard(project, draft.filter, draft.subTasks),
    [project, draft.filter, draft.subTasks],
  );
  const focus = focusOf(draft.filter);
  const focusing = useMemo(
    () => ({
      focus,
      onFocus: (ids: string[]) =>
        setDraft((d) => ({ ...d, filter: { ...d.filter, parents: ids.length ? ids : undefined } })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the focus's ids, not the list's identity
    [focus.join()],
  );
  // The cards whose nested sub-tasks are open.
  const [nestOpen, setNestOpen] = useState<Set<string>>(new Set());
  const ownPoints = draft.subTasks === 'cards';

  // Status is the columns themselves; any other grouping stacks lanes of columns.
  const nameOf = useAssigneeOf(project);
  const everyone = useEveryone(project);
  const groupBy = groupingOf(project, draft.groupBy);
  const lanes: Group[] | null = groupBy === 'status' ? null : groupsOf(project, boardTasks, groupBy, nameOf);
  const laned = (lanes?.length ?? 0) > 0;
  const single: Group = { id: 'all', label: '', icon: null, tasks: boardTasks, add: {} };
  const laneList: Group[] = lanes?.length ? lanes : [single];
  const [closedLanes, setClosedLanes] = useState<Set<string>>(new Set());
  // Folded columns stand as a narrow strip you open with a click. Done and the columns without a task start folded;
  // a column the user folds or opens keeps that choice, on this Mac.
  const foldedKey = `ava.taskFolded.${project.id}`;
  const [foldChoices, setFoldChoices] = useState<Partial<Record<TaskStatus, boolean>>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(foldedKey) ?? 'null');
      // Before the choices, the folded columns were saved as a list.
      if (Array.isArray(saved)) return Object.fromEntries(saved.map((id) => [id, true]));
      if (saved && typeof saved === 'object') return saved;
    } catch {
      // A broken value: the default.
    }
    return {};
  });
  // The project's columns, the hidden ones left out; a task in a column the board lost shows in the first of its kind.
  const columns = shownColumns(project);
  const placeOf = (task: Task) => ownColumn(project, task.status);
  // The column whose name is being edited in its header.
  const [renaming, setRenaming] = useState<string | null>(null);
  const folded = new Set<TaskStatus>(
    columns
      .filter((s) => foldChoices[s.id] ?? (s.category === 'done' || !boardTasks.some((t) => placeOf(t) === s.id)))
      .map((s) => s.id),
  );
  function fold(status: TaskStatus, on: boolean) {
    setFoldChoices((choices) => {
      const next = { ...choices, [status]: on };
      localStorage.setItem(foldedKey, JSON.stringify(next));
      return next;
    });
  }
  // The cards in the order the arrow keys walk them: lane by lane, column by column, top to bottom.
  const cells = laneList.flatMap((lane) =>
    closedLanes.has(lane.id)
      ? []
      : columns
          .filter((s) => !folded.has(s.id))
          .map((s) => ({
            lane: lane.id,
            ids: lane.tasks.filter((t) => placeOf(t) === s.id).map((t) => t.id),
          })),
  );

  // New task (the toolbar's button, C, a column's or group's +, ⌘K): the creation dialog, from the status it was
  // asked from, else Todo.
  const [creating, setCreating] = useState<Omit<NewTask, 'title'> | null>(null);
  function addTask(defaults: Omit<NewTask, 'title'> = {}) {
    if (readOnly) return;
    // Focused on one parent, a new task is one of its sub-tasks, so it shows where it was added.
    const parentId = focus.length === 1 ? focus[0] : undefined;
    setCreating({ ...sprintDefault(project, draft.filter), ...(parentId ? { parentId } : {}), ...defaults });
  }
  // ⌘K's New task, from any tab: the request is taken once.
  useEffect(() => {
    if (!newTaskRequest) return;
    addTask();
    onNewTaskTaken?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when asked
  }, [newTaskRequest]);
  // Once cards run under the column headers, the headers float on glass. Without lanes each column scrolls on its own
  // and knows it; with lanes the board scrolls as a whole, and this says so for all of them.
  const [scrolled, setScrolled] = useState(false);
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
  // Made above the FocusContext it provides, so it is given the focus: the nested sub-tasks' and the keys' menus.
  const taskMenu = useTaskMenu({ project, actions, readOnly, onOpen: setOpenId, focus: focusing });

  function onKeyDown(event: KeyboardEvent) {
    const target = event.target;
    if (open || creating) return;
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
    if (key === 'c' || key === '/') {
      event.preventDefault();
      if (key === 'c') addTask();
      else document.getElementById(`task-search-${project.id}`)?.focus();
      return;
    }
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
    if (key === 'ContextMenu' || (event.shiftKey && key === 'F10')) {
      menu(taskMenu(current));
    } else if (key === 'Enter') {
      event.preventDefault();
      setOpenId(current.id);
    } else if (key === 'x') {
      event.preventDefault();
      pick(current.id);
    } else if (key === 's') {
      menu(
        columns.map((s) => ({
          label: s.name,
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
      menu(sizeItems((size) => void apply({ size })()));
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
      const lane = laneList.find((l) => l.id === drop.lane);
      const set = lane?.set;
      void (async () => {
        await actions.moveTask(project.id, task.id, drop.status, drop.beforeId);
        // A property's lane: the card takes its option, first; the no-value lane clears it.
        if (lane?.property) {
          const { id, option } = lane.property;
          const own = valuesOf(project, task);
          const now = own[id] ?? [];
          const single = propertiesOf(project).find((p) => p.id === id)?.type === 'select';
          let next: string[] = [];
          if (option) next = single ? [option] : [option, ...now.filter((o) => o !== option)];
          if (next.join() !== now.join()) {
            await actions.updateTask(project.id, task.id, {
              ...taskFields(task),
              properties: withValue(own, id, next),
              status: drop.status,
            });
          }
          return;
        }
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

  const nest: Nest = {
    mode: draft.subTasks,
    focus,
    subsOf,
    open: nestOpen,
    onToggle: (id) =>
      setNestOpen((set) => {
        const next = new Set(set);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    onOpen: setOpenId,
    menuOf: taskMenu,
    onDragStart: setDragId,
    onDragEnd: endDrag,
  };

  const columnOf = (lane: Group, status: WorkflowColumn) => (
    <Column
      key={status.id}
      folded={folded.has(status.id)}
      onFold={(on) => fold(status.id, on)}
      renaming={renaming === status.id && lane.id === laneList[0]?.id}
      onRename={(id) => {
        if (id) fold(id, false);
        setRenaming(id);
      }}
      scrolled={scrolled}
      ownScroll={!laned}
      onNewTask={readOnly ? null : () => addTask({ status: status.id })}
      project={project}
      actions={actions}
      lane={lane.id}
      status={status.id}
      label={status.name}
      tasks={lane.tasks.filter((t) => placeOf(t) === status.id)}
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
    <CardDisplayContext value={display}>
      <FocusContext value={focusing}>
        <NestContext value={nest}>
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
              onNewTask={readOnly ? null : () => addTask()}
            />
            {draft.layout === 'list' ? (
              <TaskList
                project={project}
                actions={actions}
                tasks={boardTasks}
                subTasks={draft.subTasks}
                subsOf={subsOf}
                groupBy={draft.groupBy}
                onOpen={setOpenId}
                onNewTask={readOnly ? null : addTask}
              />
            ) : (
              <div className="relative flex min-h-0 flex-1 flex-col">
                <div
                  ref={region}
                  tabIndex={-1}
                  onKeyDown={onKeyDown}
                  onScroll={(e) => {
                    const below = e.currentTarget.scrollTop > 2;
                    if (below !== scrolled) setScrolled(below);
                  }}
                  onDragOver={(e) => {
                    if (!dragId) return;
                    edgeScroll(e, e.currentTarget, 'x');
                    // With lanes the board scrolls down as a whole; without, the column under the pointer does.
                    if (laned) edgeScroll(e, e.currentTarget, 'y');
                  }}
                  className={`min-h-0 min-w-0 flex-1 outline-none ${laned ? 'overflow-auto' : 'overflow-x-auto overflow-y-hidden'}`}
                >
                  {laned ? (
                    <div className="flex w-max min-w-full flex-col gap-5 pt-1 pr-4 pb-6 pl-3">
                      {laneList.map((lane) => (
                        <section key={lane.id} aria-label={lane.label || 'Tasks'} className="flex flex-col gap-2">
                          <h2 className="sticky left-3 flex w-fit items-center gap-1.5">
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
                              className="flex h-7 press items-center gap-1.5 rounded-control pr-2 pl-1 text-[13px] font-semibold hover:bg-hover"
                            >
                              {closedLanes.has(lane.id) ? (
                                <CaretRightIcon className="size-4 text-faint" />
                              ) : (
                                <CaretDownIcon className="size-4 text-faint" />
                              )}
                              {lane.icon}
                              {lane.label}
                              <span className="num font-normal text-faint">{lane.tasks.length}</span>
                              {pointsTotal(lane.tasks, project.tasks, ownPoints) !== null && (
                                <span className="num font-normal text-faint" title={pointsTitle(ownPoints)}>
                                  {formatPoints(pointsTotal(lane.tasks, project.tasks, ownPoints) ?? 0)}
                                </span>
                              )}
                            </button>
                          </h2>
                          {!closedLanes.has(lane.id) && (
                            <div className="flex items-start gap-2.5">{columns.map((s) => columnOf(lane, s))}</div>
                          )}
                        </section>
                      ))}
                    </div>
                  ) : (
                    <div className="flex h-full w-max min-w-full gap-2.5 pt-1 pr-4 pl-3">
                      {columns.map((s) => columnOf(single, s))}
                    </div>
                  )}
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
            {creating && (
              <TaskCreate
                project={project}
                actions={actions}
                defaults={creating}
                onOpen={setOpenId}
                onClose={() => {
                  setCreating(null);
                  region.current?.focus({ preventScroll: true });
                }}
              />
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
        </NestContext>
      </FocusContext>
    </CardDisplayContext>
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
  onNewTask,
}: {
  project: Project;
  actions: ProjectActions;
  views: TaskView[];
  current: TaskView | null;
  draft: Draft;
  changed: boolean;
  onSelect: (view: TaskView | null) => void;
  onChange: (next: Partial<Draft>) => void;
  /** Null on a shared board that takes no change. */
  onNewTask: (() => void) | null;
}) {
  const { openMenu, confirm } = useOverlay();
  // Hidden projects stay mounted: only the one on screen fills the title bar.
  const active = useContext(ActiveProject);
  const [naming, setNaming] = useState<{ id: string | null; name: string } | null>(null);
  const { filter } = draft;
  const versions = versionsOf(project.tasks);
  const services = shownServices(project.services);
  const tags = tagsOf(project.tasks);
  const everyone = useEveryone(project);
  const nameOf = useAssigneeOf(project);
  const focus = focusOf(filter);
  const parents = parentsOf(project);

  type ListKey = Exclude<keyof TaskFilter, 'text' | 'archived' | 'properties'>;
  const listOf = (key: ListKey): readonly string[] => filter[key] ?? [];
  const toggle = (key: ListKey, value: string) => {
    const list = listOf(key);
    const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
    onChange({ filter: { ...filter, [key]: next } });
  };
  const has = (key: ListKey, value: string) => listOf(key).includes(value);
  // A property's filter: its key is the property's id, or `via:<id>` for its rollup.
  const hasProperty = (key: string, value: string) => Boolean(filter.properties?.[key]?.includes(value));
  const toggleProperty = (key: string, value: string) => {
    const list = filter.properties?.[key] ?? [];
    const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
    const properties = { ...filter.properties, [key]: next };
    if (!next.length) delete properties[key];
    onChange({ filter: { ...filter, properties } });
  };

  function filterMenu(event: MouseEvent) {
    openMenu(event, [
      {
        label: 'Status',
        icon: CircleDashedIcon,
        submenu: shownColumns(project).map((s) => ({
          label: s.name,
          checked: has('statuses', s.id),
          onSelect: () => toggle('statuses', s.id),
        })),
      },
      {
        label: 'Type',
        icon: ShapesIcon,
        submenu: TASK_TYPES.map((t) => ({
          label: t.label,
          mark: <TaskTypeIcon type={t.id} />,
          checked: has('types', t.id),
          onSelect: () => toggle('types', t.id),
        })),
      },
      {
        label: 'Assignee',
        icon: UserIcon,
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
        label: 'Parent',
        icon: CrosshairSimpleIcon,
        hint: focus.length ? String(focus.length) : undefined,
        submenu: parents.length
          ? parents.map((t) => {
              const done = progress(project.tasks, t.id, project);
              return {
                label: taskName(project, t),
                mark: <TaskTypeIcon type={typeOf(t)} />,
                hint: `${done.done}/${done.total}`,
                checked: has('parents', t.id),
                onSelect: () => toggle('parents', t.id),
              };
            })
          : [{ label: 'No task has sub-tasks', disabled: true, onSelect: () => {} }],
      },
      ...(sprintsOn(project)
        ? [
            {
              label: 'Sprint',
              icon: PersonSimpleRunIcon,
              submenu: [
                {
                  label: 'Current sprint',
                  hint: currentSprint(project)?.name ?? 'None under way',
                  checked: has('sprints', 'current'),
                  onSelect: () => toggle('sprints', 'current'),
                },
                'separator' as const,
                ...openSprints(project).map((s) => ({
                  label: s.name,
                  checked: has('sprints', s.id),
                  onSelect: () => toggle('sprints', s.id),
                })),
                { label: 'No sprint', checked: has('sprints', 'none'), onSelect: () => toggle('sprints', 'none') },
              ],
            },
          ]
        : []),
      {
        label: 'Priority',
        icon: CellSignalHighIcon,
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
        icon: TagIcon,
        submenu: [
          ...versions.map((v) => ({ label: v, checked: has('versions', v), onSelect: () => toggle('versions', v) })),
          ...(versions.length ? ['separator' as const] : []),
          { label: 'No version', checked: has('versions', 'none'), onSelect: () => toggle('versions', 'none') },
        ],
      },
      {
        label: 'Service',
        icon: CubeIcon,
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
        icon: HashIcon,
        submenu: [
          ...tags.map((t) => ({ label: t, checked: has('tags', t), onSelect: () => toggle('tags', t) })),
          ...(tags.length ? ['separator' as const] : []),
          { label: 'No tag', checked: has('tags', 'none'), onSelect: () => toggle('tags', 'none') },
        ],
      },
      ...propertiesOf(project).flatMap((property) =>
        [false, true].map((via) => {
          const key = `${via ? VIA : ''}${property.id}`;
          let icon = property.type === 'select' ? CaretCircleDownIcon : ListChecksIcon;
          if (via) icon = TreeStructureIcon;
          return {
            label: propertyLabel(property, via),
            icon,
            submenu: [
              ...property.options.map((o) => ({
                label: o.name,
                mark: <span aria-hidden className={`size-2.5 rounded-full bg-current ${optionColour(o)}`} />,
                checked: hasProperty(key, o.id),
                onSelect: () => toggleProperty(key, o.id),
              })),
              ...(property.options.length ? ['separator' as const] : []),
              {
                label: via ? 'None from its services' : 'Empty',
                checked: hasProperty(key, 'none'),
                onSelect: () => toggleProperty(key, 'none'),
              },
            ],
          };
        }),
      ),
      {
        label: 'Links',
        icon: GitPullRequestIcon,
        submenu: [
          {
            label: `Has a ${changeNoun(projectForge(project))}`,
            checked: has('links', 'pullRequest'),
            onSelect: () => toggle('links', 'pullRequest'),
          },
          { label: 'Has an issue', checked: has('links', 'issue'), onSelect: () => toggle('links', 'issue') },
          { label: 'No link', checked: has('links', 'none'), onSelect: () => toggle('links', 'none') },
        ],
      },
      {
        label: 'Due date',
        icon: CalendarDotsIcon,
        submenu: [
          { label: 'Overdue', checked: has('dues', 'overdue'), onSelect: () => toggle('dues', 'overdue') },
          { label: 'In the next seven days', checked: has('dues', 'week'), onSelect: () => toggle('dues', 'week') },
          { label: 'No date', checked: has('dues', 'none'), onSelect: () => toggle('dues', 'none') },
        ],
      },
      'separator',
      {
        label: 'Archived tasks',
        icon: ArchiveIcon,
        checked: Boolean(filter.archived),
        onSelect: () => onChange({ filter: { ...filter, archived: !filter.archived } }),
      },
      ...(filterCount(shownFilter(project, filter)) > 0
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

  function deleteView(view: TaskView) {
    void confirm({
      title: `Delete the view “${view.name}”?`,
      body: 'Its tasks stay; only this way of showing them goes.',
      confirmLabel: 'Delete view',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      void actions.deleteTaskView(project.id, view.id);
      if (current?.id === view.id) onSelect(null);
    });
  }

  /** The saved views, and what can be done with the one on screen. */
  function viewsMenu(event: MouseEvent) {
    event.preventDefault();
    openMenu(event, [
      { label: 'All tasks', icon: StackIcon, checked: current === null, onSelect: () => onSelect(null) },
      ...views.map((view) => ({
        label: view.name,
        icon: view.layout === 'list' ? ListBulletsIcon : KanbanIcon,
        checked: current?.id === view.id,
        onSelect: () => onSelect(view),
      })),
      'separator',
      { label: 'New view from this one…', icon: PlusIcon, onSelect: () => setNaming({ id: null, name: '' }) },
      ...(current
        ? [
            ...(changed
              ? [
                  {
                    label: 'Save view',
                    onSelect: () => void actions.saveTaskView(project.id, { ...current, ...draft }),
                  },
                  { label: 'Reset changes', onSelect: () => onSelect(current) },
                ]
              : []),
            { label: 'Rename view…', onSelect: () => setNaming({ id: current.id, name: current.name }) },
            'separator' as const,
            { label: 'Delete view…', danger: true, onSelect: () => deleteView(current) },
          ]
        : []),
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
      row('Size', 'e'),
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
    toggleProperty,
  );
  const filters = filterCount(shownFilter(project, filter));
  const quiet =
    'flex h-7 press shrink-0 items-center gap-1.5 rounded-control px-2 text-[13px] font-medium text-muted hover:bg-hover hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0';

  return (
    <>
      {active && (
        <TitleBarSlot>
          <div className="ml-1 flex shrink-0 items-center gap-1">
            <Tabs label="Layout" value={draft.layout} options={LAYOUTS} onChange={(layout) => onChange({ layout })} />
            {naming ? (
              <ViewNameInput naming={naming} onName={setNaming} onSubmit={saveName} />
            ) : (
              <button
                type="button"
                aria-haspopup="menu"
                title="Views"
                onClick={viewsMenu}
                onContextMenu={viewsMenu}
                className={`${quiet} max-w-48 ${current ? 'text-foreground' : ''}`}
              >
                <StackSimpleIcon />
                <span className="truncate">{current?.name ?? 'All tasks'}</span>
                {changed && <span aria-label="Changed" className="size-1.5 shrink-0 rounded-full bg-accent" />}
                <CaretDownIcon className="text-faint" />
              </button>
            )}
            {current && changed && (
              <>
                <Button variant="ghost" onClick={() => onSelect(current)}>
                  Reset
                </Button>
                <Button onClick={() => void actions.saveTaskView(project.id, { ...current, ...draft })}>
                  Save view
                </Button>
              </>
            )}
          </div>
          <span data-tauri-drag-region className="min-w-2 flex-1 self-stretch" />
          <div className="flex shrink-0 items-center gap-0.5">
            {/* The search folds to its icon; it opens on a click, on / or while it holds words. */}
            <label
              title="Search tasks (/)"
              className="group/search flex h-7 w-7 items-center gap-1.5 rounded-control px-1.5 text-muted transition-[width,background-color,box-shadow] duration-200 ease-out focus-within:w-52 focus-within:bg-panel focus-within:shadow-[inset_0_0_0_1px_var(--color-border-strong)] hover:bg-hover hover:text-foreground has-[input:not(:placeholder-shown)]:w-52 has-[input:not(:placeholder-shown)]:bg-panel has-[input:not(:placeholder-shown)]:shadow-[inset_0_0_0_1px_var(--color-border)]"
            >
              <MagnifyingGlassIcon className="size-4 shrink-0" />
              <input
                id={`task-search-${project.id}`}
                aria-label="Search tasks"
                placeholder="Search tasks"
                value={filter.text ?? ''}
                onChange={(e) => onChange({ filter: { ...filter, text: e.target.value } })}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return;
                  onChange({ filter: { ...filter, text: '' } });
                  e.currentTarget.blur();
                }}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-faint"
              />
            </label>
            {sprintsOn(project) && (
              <button
                type="button"
                aria-pressed={has('sprints', 'current')}
                title={
                  currentSprint(project)
                    ? `Only the tasks of ${currentSprint(project)?.name}, the sprint under way`
                    : 'No sprint is under way'
                }
                onClick={() => toggle('sprints', 'current')}
                className={`${quiet} aria-pressed:bg-accent-soft aria-pressed:text-accent-text`}
              >
                <PersonSimpleRunIcon />
                <span className="max-[1280px]:hidden">{currentSprint(project)?.name ?? 'Current sprint'}</span>
              </button>
            )}
            <button
              type="button"
              title="Filter"
              onClick={filterMenu}
              className={`${quiet} ${filters > 0 ? 'text-foreground' : ''}`}
            >
              <FunnelSimpleIcon />
              <span className="max-[1280px]:hidden">Filter</span>
              {filters > 0 && (
                <span className="num rounded-chip bg-accent-soft px-1 text-xs text-accent-text">{filters}</span>
              )}
            </button>
            <button
              type="button"
              title={`Sub-tasks: ${subTaskLabel(draft.layout, draft.subTasks).toLowerCase()}`}
              onClick={(e) =>
                openMenu(
                  e,
                  SUB_TASK_MODES.map((m) => ({
                    label: subTaskLabel(draft.layout, m.id),
                    hint: draft.layout === 'list' && m.id === 'hidden' ? 'Folded under their parent' : m.detail,
                    checked: draft.subTasks === m.id,
                    onSelect: () => onChange({ subTasks: m.id }),
                  })),
                )
              }
              className={`${quiet} ${draft.subTasks === 'hidden' ? '' : 'text-foreground'}`}
            >
              <TreeViewIcon />
              <span className="max-[1280px]:hidden">Sub-tasks: {subTaskShort(draft.layout, draft.subTasks)}</span>
            </button>
            <button
              type="button"
              title={`Group by ${groupLabel(project, draft.groupBy).toLowerCase()}`}
              onClick={(e) =>
                openMenu(e, [
                  ...GROUPS.map((g) => ({
                    label: g.label,
                    checked: draft.groupBy === g.id,
                    onSelect: () => onChange({ groupBy: g.id }),
                  })),
                  ...(propertiesOf(project).length ? ['separator' as const] : []),
                  ...groupsFor(project)
                    .slice(GROUPS.length)
                    .map((g) => ({
                      label: g.label,
                      checked: draft.groupBy === g.id,
                      onSelect: () => onChange({ groupBy: g.id }),
                    })),
                ])
              }
              className={quiet}
            >
              <StackIcon />
              <span className="max-[1280px]:hidden">Group: {groupLabel(project, draft.groupBy)}</span>
            </button>
            {draft.layout === 'board' && (
              <CardFieldsButton fields={draft.cardFields} onChange={(cardFields) => onChange({ cardFields })} />
            )}
            {draft.layout === 'board' && (
              <IconButton label="Keyboard shortcuts" onClick={helpMenu}>
                <KeyboardIcon />
              </IconButton>
            )}
            {onNewTask && (
              <Button onClick={onNewTask} title="New task (C)" className="ml-1.5">
                <PlusIcon />
                New task
                <kbd className="ml-0.5 font-sans text-[11px] text-faint">C</kbd>
              </Button>
            )}
          </div>
        </TitleBarSlot>
      )}
      {(chips.length > 0 || focus.length > 0) && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pt-1 pb-2">
          {focus.length > 0 && (
            <FocusChip
              project={project}
              focus={focus}
              onClear={() => onChange({ filter: { ...filter, parents: undefined } })}
            />
          )}
          {chips.map((chip) => (
            <span
              key={chip.key}
              className="flex h-6 items-center gap-1 rounded-chip bg-panel pr-0.5 pl-2 text-xs shadow-[inset_0_0_0_1px_var(--color-border)]"
            >
              <span className="text-muted">{chip.field}</span>
              <span>{chip.label}</span>
              <button
                type="button"
                aria-label={`Remove ${chip.field} ${chip.label}`}
                onClick={chip.remove}
                className="grid size-5 place-items-center rounded-chip text-muted hover:bg-hover hover:text-foreground"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={() => onChange({ filter: { text: filter.text } })}
            className="h-6 rounded-chip px-2 text-xs text-muted hover:bg-hover hover:text-foreground"
          >
            Clear
          </button>
        </div>
      )}
    </>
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
        className="h-7 w-40 rounded-control border border-accent bg-panel px-2 text-[13px] ring-3 ring-accent/20 outline-none"
      />
    </form>
  );
}

/** What a points total counts: each card its own size when sub-tasks are cards, else with its sub-tasks'. */
export const pointsTitle = (own: boolean): string =>
  own ? 'Sizes as points, each card its own' : 'Sizes as points, with the sub-tasks';

/** A sub-task mode as the menu says it; the list folds its sub-tasks where the board hides them. */
function subTaskLabel(layout: TaskView['layout'], mode: SubTaskMode): string {
  if (layout === 'list' && mode === 'hidden') return 'Folded';
  if (layout === 'list' && mode === 'cards') return 'As their own rows';
  if (layout === 'list' && mode === 'nested') return 'Indented under their parent';
  return SUB_TASK_MODES.find((m) => m.id === mode)?.label ?? 'Hidden';
}

/** The mode in a word, for the toolbar. */
function subTaskShort(layout: TaskView['layout'], mode: SubTaskMode): string {
  if (mode === 'cards') return layout === 'list' ? 'Rows' : 'Cards';
  if (mode === 'nested') return 'Nested';
  return layout === 'list' ? 'Folded' : 'Hidden';
}

/** The parents the board is focused on, by name; one click clears the focus. */
function FocusChip({ project, focus, onClear }: { project: Project; focus: string[]; onClear: () => void }) {
  const names = focus.map((id) => {
    const parent = project.tasks.find((t) => t.id === id);
    return parent ? taskName(project, parent, 40) : 'A task that went';
  });
  return (
    <span
      className="flex h-6 max-w-full min-w-0 items-center gap-1 rounded-chip bg-accent-soft pr-0.5 pl-2 text-xs text-accent-text"
      title={`The sub-tasks of ${names.join(', ')}`}
    >
      <CrosshairSimpleIcon className="size-3.5 shrink-0" />
      <span className="shrink-0">Sub-tasks of</span>
      <span className="min-w-0 truncate font-medium">{names.join(', ')}</span>
      <button
        type="button"
        aria-label="Clear the focus"
        title="Clear the focus"
        onClick={onClear}
        className="grid size-5 shrink-0 place-items-center rounded-chip hover:bg-hover"
      >
        <XIcon className="size-3" />
      </button>
    </span>
  );
}

type Chip = { key: string; field: string; label: string; remove: () => void };

/** A sprint filter's value in words: `None`, `Current (Sprint 9)`, a sprint's name. */
function sprintChipLabel(project: Project, id: string): string {
  if (id === 'none') return 'None';
  if (id === 'current') {
    const current = currentSprint(project);
    return current ? `Current (${current.name})` : 'Current';
  }
  return sprintsOf(project).find((s) => s.id === id)?.name ?? 'A sprint that went';
}

/** One chip per filter value, to see and remove it. */
function chipsOf(
  filter: TaskFilter,
  project: Project,
  nameOf: (id: string) => string,
  toggle: (key: Exclude<keyof TaskFilter, 'text' | 'archived' | 'properties'>, value: string) => void,
  onArchived: (archived: boolean) => void,
  toggleProperty: (key: string, value: string) => void,
): Chip[] {
  const chip = (
    key: Exclude<keyof TaskFilter, 'text' | 'archived' | 'properties'>,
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
    ...(filter.statuses ?? []).map((s) => chip('statuses', 'Status', s, statusLabel(project, s))),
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
    ...(sprintsOn(project) ? (filter.sprints ?? []) : []).map((id) =>
      chip('sprints', 'Sprint', id, sprintChipLabel(project, id)),
    ),
    ...(filter.dues ?? []).map((d) =>
      chip('dues', 'Due', d, { overdue: 'Overdue', week: 'Next 7 days', none: 'No date' }[d]),
    ),
    ...(filter.links ?? []).map((l) =>
      chip(
        'links',
        'Links',
        l,
        { pullRequest: changeNoun(projectForge(project), { capital: true }), issue: 'Issue', none: 'None' }[l],
      ),
    ),
    ...Object.entries(filter.properties ?? {}).flatMap(([key, values]) => {
      const found = propertyOfKey(project, key);
      if (!found) return [];
      return values.map((value) => ({
        key: `property:${key}:${value}`,
        field: propertyLabel(found.property, found.via),
        label:
          value === 'none'
            ? 'None'
            : (found.property.options.find((o) => o.id === value)?.name ?? 'An option that went'),
        remove: () => toggleProperty(key, value),
      }));
    }),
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
  /** Folded to a narrow strip that opens on a click (and still takes a dropped card). */
  folded: boolean;
  onFold: (folded: boolean) => void;
  /** Its name is being edited in its header. */
  renaming: boolean;
  onRename: (id: string | null) => void;
  /** Cards run under the header (the board scrolled, with lanes): it floats on glass. */
  scrolled: boolean;
  /** The column scrolls on its own, under its header (a board without lanes). */
  ownScroll: boolean;
  /** Opens the creation dialog on this column's status; null on a board that takes no change. */
  onNewTask: (() => void) | null;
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
  folded,
  onFold,
  renaming,
  onRename,
  scrolled,
  ownScroll,
  onNewTask,
  onCardClick,
  ...handlers
}: ColumnProps) {
  const list = useRef<HTMLUListElement>(null);
  // Its own cards run under its header.
  const [underHeader, setUnderHeader] = useState(false);
  const glass = ownScroll ? underHeader : scrolled;
  const { openMenu, confirm } = useOverlay();
  const readOnly = useReadOnly();
  const taskMenu = useTaskMenu({ project, actions, readOnly, onOpen: handlers.onOpen });
  const column = workflowColumn(project, status);

  // The card the pointer is above the middle of comes after the drop point.
  function dragOver(event: DragEvent) {
    if (!dragId) return;
    event.preventDefault();
    if (ownScroll) edgeScroll(event, event.currentTarget, 'y');
    const cards = [...(list.current?.querySelectorAll<HTMLElement>('[data-task-id]') ?? [])];
    const below = cards.find((card) => {
      const box = card.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    });
    const beforeId = below?.dataset.taskId ?? null;
    if (drop?.beforeId !== beforeId || drop.status !== status) handlers.onDragOver({ status, beforeId, lane });
  }

  const indicator = <li aria-hidden="true" className="h-0.5 rounded-full bg-accent" />;

  // The limit counts the whole column, whatever the filters hide.
  const limit = wipLimit(project, status);
  const total = project.tasks.filter((t) => t.status === status && t.parentId === null && !t.archived).length;
  const over = limit !== null && total > limit && tasks.length > 0;
  const ownPoints = useContext(NestContext).mode === 'cards';
  const points = pointsTotal(tasks, project.tasks, ownPoints);
  function columnMenu(event: MouseEvent) {
    event.preventDefault();
    const raw = project.settings?.['board.wipLimits'];
    const limits: Record<string, unknown> = raw && typeof raw === 'object' ? { ...raw } : {};
    const set = (n: number | null) => {
      if (n === null) delete limits[status];
      else limits[status] = n;
      void optimistic({
        call: () => api.setProjectSetting(project.id, 'board.wipLimits', Object.keys(limits).length ? limits : null),
        error: 'Couldn’t set the WIP limit',
      });
    };
    openMenu(event, [
      ...(readOnly ? [] : [{ label: 'Add a task', icon: PlusIcon, onSelect: () => onNewTask?.() }]),
      { label: 'Fold the column', icon: ArrowsInLineHorizontalIcon, onSelect: () => onFold(true) },
      ...(readOnly ? [] : columnItems()),
      'separator',
      {
        label: 'WIP limit',
        icon: GaugeIcon,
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
      {
        label: 'Edit columns…',
        icon: KanbanIcon,
        onSelect: () => window.dispatchEvent(new Event(OPEN_PROJECT_SETTINGS)),
      },
    ]);
  }

  /** What changes the column itself: its name, colour, kind, place; a new one after it; hiding or deleting it. */
  function columnItems(): MenuItem[] {
    const save = (columns: WorkflowColumn[] | null, moves: Record<string, string> = {}) =>
      columns && void saveWorkflow(project, columns, moves);
    const others = columnsOf(project).filter((c) => c.id !== status);
    const inIt = project.tasks.filter((t) => t.status === status).length;
    const tasksWord = `${inIt} task${inIt === 1 ? '' : 's'}`;
    return [
      'separator',
      { label: 'Rename', icon: PencilSimpleIcon, onSelect: () => onRename(status) },
      {
        label: 'Colour',
        icon: PaletteIcon,
        submenu: [
          {
            label: 'Its kind’s',
            checked: !column.colour,
            onSelect: () => save(withColumn(project, status, { colour: null })),
          },
          ...COLUMN_COLOURS.map((c) => ({
            label: c.label,
            mark: <span aria-hidden="true" className={`size-2.5 rounded-full bg-current ${c.className}`} />,
            checked: column.colour === c.id,
            onSelect: () => save(withColumn(project, status, { colour: c.id })),
          })),
        ],
      },
      {
        label: 'Kind',
        icon: CircleDashedIcon,
        hint: CATEGORIES.find((c) => c.id === column.category)?.label,
        submenu: CATEGORIES.map((c) => ({
          label: c.label,
          hint: c.detail,
          checked: column.category === c.id,
          onSelect: () => save(withColumn(project, status, { category: c.id })),
        })),
      },
      {
        label: 'Move left',
        icon: ArrowLeftIcon,
        disabled: !shifted(project, status, -1),
        onSelect: () => save(shifted(project, status, -1)),
      },
      {
        label: 'Move right',
        icon: ArrowRightIcon,
        disabled: !shifted(project, status, 1),
        onSelect: () => save(shifted(project, status, 1)),
      },
      {
        label: 'Add a column after',
        icon: PlusIcon,
        onSelect: () => {
          const { columns, id } = added(project, status);
          void saveWorkflow(project, columns).then((saved) => saved && onRename(id));
        },
      },
      {
        label: 'Hide the column',
        icon: EyeSlashIcon,
        onSelect: async () => {
          if (
            inIt > 0 &&
            !(await confirm({
              title: `Hide ${column.name}?`,
              body: `Its ${tasksWord} stay in it, off the board; the list and filters still show them. Show it again from the project’s settings.`,
              confirmLabel: 'Hide',
            }))
          )
            return;
          save(withColumn(project, status, { hidden: true }));
        },
      },
      {
        label: 'Delete the column',
        icon: TrashIcon,
        danger: true,
        submenu:
          inIt === 0
            ? [{ label: `Delete ${column.name}`, danger: true, onSelect: () => save(others) }]
            : others.map((c) => ({
                label: `Move its ${tasksWord} to ${c.name}`,
                onSelect: async () => {
                  const ok = await confirm({
                    title: `Delete ${column.name}?`,
                    body: `Its ${tasksWord} move to ${c.name}.`,
                    confirmLabel: 'Delete the column',
                    danger: true,
                  });
                  if (ok) save(others, { [status]: c.id });
                },
              })),
      },
    ];
  }

  const count = (
    <span
      className={`num shrink-0 ${over ? 'text-warning' : 'text-faint'}`}
      title={over ? `Over its limit of ${limit}` : undefined}
    >
      {limit === null || lane !== 'all' ? tasks.length : `${total}/${limit}`}
    </span>
  );

  if (folded) {
    // Read top to bottom, as a closed drawer's label: open it, or drop a card on it.
    const dropping = drop?.status === status;
    return (
      <button
        type="button"
        aria-label={`${label}, ${tasks.length} task${tasks.length === 1 ? '' : 's'}: open the column`}
        title={`Open ${label}`}
        onClick={() => onFold(false)}
        onContextMenu={columnMenu}
        onDragOver={(event) => {
          if (!dragId) return;
          event.preventDefault();
          if (!dropping) handlers.onDragOver({ status, beforeId: null, lane });
        }}
        onDrop={handlers.onDrop}
        className={`flex h-40 w-10 shrink-0 press cursor-default flex-col items-center gap-2.5 self-start rounded-plate py-2.5 text-[13px] font-semibold shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-hover ${
          dropping ? 'bg-accent-soft shadow-[inset_0_0_0_1.5px_var(--color-accent)]' : ''
        }`}
      >
        <ColumnIcon project={project} status={status} className="size-4" />
        <span className="flex items-center gap-2.5 [writing-mode:vertical-rl]">
          {label}
          <span className="font-normal">{count}</span>
        </span>
      </button>
    );
  }

  return (
    <section
      aria-label={label}
      onDragOver={dragOver}
      onDrop={handlers.onDrop}
      onScroll={
        ownScroll
          ? (e) => {
              const now = e.currentTarget.scrollTop > 2;
              if (now !== underHeader) setUnderHeader(now);
            }
          : undefined
      }
      className={`flex shrink-0 flex-col gap-2 ${
        // A scrolling column clips what overflows it: 4px on each side keep a focused card's outline whole.
        ownScroll ? '-mx-1 min-h-0 w-[228px] overflow-y-auto overscroll-contain px-1 pb-6' : 'w-[220px]'
      }`}
    >
      <h2
        onContextMenu={columnMenu}
        className={`group/column sticky z-10 flex h-[30px] shrink-0 items-center gap-1.5 rounded-control pr-0.5 pl-1.5 transition-[background-color,box-shadow] duration-200 ${
          ownScroll ? 'top-0' : 'top-1'
        } ${glass ? 'glass' : ''}`}
      >
        <ColumnIcon project={project} status={status} className="size-4" />
        {renaming ? (
          <ColumnNameInput
            name={label}
            onDone={(name) => {
              onRename(null);
              if (name && name !== label) void saveWorkflow(project, withColumn(project, status, { name }));
            }}
          />
        ) : (
          <span className="min-w-0 truncate font-semibold" onDoubleClick={() => !readOnly && onRename(status)}>
            {label}
          </span>
        )}
        {count}
        {points !== null && (
          <span className="num shrink-0 whitespace-nowrap text-faint" title={pointsTitle(ownPoints)}>
            {formatPoints(points)}
          </span>
        )}
        <span className="flex-1" />
        {/* Takes no room until the pointer is on the header, so the label keeps it. */}
        <IconButton
          label={`${label} column options`}
          size="sm"
          onClick={columnMenu}
          className="w-0 overflow-hidden group-hover/column:w-6 focus-visible:w-6"
        >
          <DotsThreeIcon />
        </IconButton>
        {onNewTask && (
          <IconButton label={`Add a task to ${label}`} size="sm" onClick={onNewTask}>
            <PlusIcon />
          </IconButton>
        )}
      </h2>
      <ul ref={list} className="flex flex-col gap-2">
        {tasks.map((task) => (
          <li key={task.id} data-task-id={task.id} className="flex flex-col gap-2">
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
              menu={() => taskMenu(task)}
              onDragStart={() => handlers.onDragStart(task.id)}
              onDragEnd={handlers.onDragEnd}
            />
          </li>
        ))}
        {drop && drop.beforeId === null && indicator}
      </ul>
    </section>
  );
}

/** A column's name, edited in its header: Enter or leaving saves, Escape cancels. */
function ColumnNameInput({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(name);
  const done = useRef(false);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next?.trim() || null);
  };
  return (
    <input
      aria-label="Column name"
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(value);
        else if (e.key === 'Escape') finish(null);
        e.stopPropagation();
      }}
      className="h-6 min-w-0 flex-1 rounded-chip bg-well px-1.5 font-semibold outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--color-accent)]"
    />
  );
}

/** How near an edge of a scrolling box the pointer starts scrolling it while a card is dragged, in pixels. */
const EDGE = 56;

/**
 * Scrolls `box` along `axis` while a dragged card is near one of its edges, faster the nearer: a drag fires `dragover`
 * every few milliseconds even when the pointer rests, so each one moves it a step.
 */
function edgeScroll(event: DragEvent, box: Element, axis: 'x' | 'y') {
  const rect = box.getBoundingClientRect();
  const [at, start, end] =
    axis === 'y' ? [event.clientY, rect.top, rect.bottom] : [event.clientX, rect.left, rect.right];
  const step = (distance: number) => Math.ceil(((EDGE - distance) / EDGE) * 18);
  let delta = 0;
  if (at - start < EDGE) delta = -step(at - start);
  else if (end - at < EDGE) delta = step(end - at);
  if (delta === 0) return;
  if (axis === 'y') box.scrollTop += delta;
  else box.scrollLeft += delta;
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
  /** Its menu: on a right click, the context-menu key or Shift+F10. */
  menu: () => MenuItem[];
  /** A shared board that takes no change: the card does not drag. */
  readOnly: boolean;
};

/** `#214` for a GitHub or GitLab pull request or issue URL, else null. */
function numberOf(url: string | null | undefined): string | null {
  const match = url ? /\/(pull|issues|merge_requests)\/(\d+)/.exec(url) : null;
  // GitLab names a merge request `!12`.
  return match ? `${match[1] === 'merge_requests' ? '!' : '#'}${match[2]}` : null;
}

/**
 * A quiet card on a plate: its key, priority and people on top, the title, what blocks it, its facts as small chips,
 * and the agent working on it at its foot. Which facts show is the view's Display panel.
 */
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
  menu,
}: CardProps) {
  const { openMenu, menuKey } = useOverlay();
  const services = servicesOf(project, task);
  const service = services[0];
  const people = useTaskAssignees(project, task);
  const size = sizeOf(project.tasks, task);
  const due = dueLabel(task, project);
  const waiting = isDone(project, task.status) ? [] : openBlockers(project.tasks, task, project);
  const claim = useClaim(task.id);
  const { fields, agentsOf } = useCardDisplay();
  const show = (field: CardField) => fields.has(field);
  const progress = workProgress(
    project.tasks,
    task,
    { subTasks: show('subTasks'), checklist: show('checklist') },
    project,
  );
  const agents = show('agents') ? agentsOf(task.id) : [];
  const comments = task.comments?.length ?? 0;
  const tags = show('tags') ? (task.tags ?? []) : [];
  const assignees = show('assignees') ? people : [];
  const blocker = waiting[0];
  const pull = pullOfTask(usePulls(), task);
  const ready = mergeReady(task, pull, project);
  const failing = pull?.pullState === 'open' && pull.state === 'failing';
  // Its parent, named on a sub-task's card; its own sub-tasks, nested in it when the view says so.
  const nest = useContext(NestContext);
  const parent = showsParent(task, nest.focus) ? project.tasks.find((t) => t.id === task.parentId) : undefined;
  const nested = nest.mode === 'nested' ? nest.subsOf(task.id) : [];
  let prTone = '';
  if (failing) prTone = 'bg-danger/10! text-danger!';
  else if (ready) prTone = 'bg-success/10! text-success!';

  let ring =
    'shadow-[inset_0_0_0_1px_var(--color-border)] hover:shadow-[inset_0_0_0_1px_var(--color-border-strong),0_6px_16px_-8px_var(--ava-glass-depth)]';
  if (selected || picked) ring = 'shadow-[inset_0_0_0_1.5px_var(--color-accent)]';
  else if (focused) ring = 'shadow-[inset_0_0_0_1.5px_var(--color-border-strong)]';

  const chips = [
    show('services') && service && (
      <span key="service" className={CHIP} title={services.map((s) => s.name).join(', ')}>
        <span className="truncate">{service.name}</span>
        {services.length > 1 && <span className="num">+{services.length - 1}</span>}
      </span>
    ),
    show('due') && due && (
      <span key="due" className={`${CHIP} ${due.late ? 'bg-danger/10 text-danger' : ''}`}>
        <CalendarDotsIcon />
        {due.text}
      </span>
    ),
    show('estimate') && size.points !== null ? (
      <span key="estimate" className={CHIP} title={sizeTitle(size)}>
        <TShirtIcon />
        <span className="num">{size.own ?? formatPoints(size.points)}</span>
      </span>
    ) : null,
    show('version') && task.version && (
      <span key="version" className={CHIP} title="Version">
        <TagIcon />
        {task.version}
      </span>
    ),
    show('links') && task.pullRequest && (
      <span
        key="pr"
        className={`${CHIP} ${prTone}`}
        title={pull ? pullTitle(pull) : `Linked ${pullNoun(task.pullRequest)}`}
      >
        <GitPullRequestIcon />
        {numberOf(task.pullRequest) ??
          changeNoun(isMergeRequestUrl(task.pullRequest) ? 'gitlab' : 'github', { capital: true })}
        {pullsOfTask(task).length > 1 && (
          <span title={pullsOfTask(task).join('\n')}>+{pullsOfTask(task).length - 1}</span>
        )}
        {pull && <CiDot pull={pull} />}
        {failing && <span>CI failing</span>}
        {ready && <span>Ready to merge</span>}
      </span>
    ),
    show('links') && task.issue && (
      <span key="issue" className={CHIP} title="Linked issue">
        <RecordIcon />
        {numberOf(task.issue) ?? 'Issue'}
      </span>
    ),
    show('comments') && comments > 0 && (
      <span key="comments" className={CHIP} title="Comments">
        <ChatIcon />
        <span className="num">{comments}</span>
      </span>
    ),
    ...tags.slice(0, 3).map((tag) => (
      <span key={`tag:${tag}`} className={CHIP}>
        <span className={`size-1.5 shrink-0 rounded-full ${tagDot(tag)}`} aria-hidden />
        <span className="truncate">{tag}</span>
      </span>
    )),
    tags.length > 3 && (
      <span key="tags+" className={CHIP} title={tags.slice(3).join(', ')}>
        +{tags.length - 3}
      </span>
    ),
    // The task's own values of the project's properties, each option with its colour.
    ...(show('properties') ? propertiesOf(project) : []).flatMap((property) =>
      optionsOf(property, valuesOf(project, task)[property.id]).map((o) => (
        <span key={`property:${property.id}:${o.id}`} className={CHIP} title={`${property.name}: ${o.name}`}>
          <span aria-hidden className={`size-1.5 shrink-0 rounded-full bg-current ${optionColour(o)}`} />
          <span className="truncate">{o.name}</span>
        </span>
      )),
    ),
  ].filter(Boolean);

  return (
    // A div, not a button: the agent's line inside it is a button of its own.
    <div
      role="button"
      tabIndex={0}
      draggable={!readOnly}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || menuKey(event, menu)) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.click();
      }}
      onContextMenu={(event) => openMenu(event, menu())}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', task.title);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      aria-pressed={selected || picked}
      className={`relative flex w-full cursor-default flex-col gap-[7px] rounded-plate px-3 pt-2.5 pb-[11px] text-left transition-[box-shadow,transform,opacity] duration-150 ease-out outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-[0.985] ${
        picked ? 'bg-[color-mix(in_oklab,var(--color-accent)_10%,var(--color-panel))]' : 'bg-panel'
      } ${ring} ${dragging ? 'opacity-40' : ''}`}
    >
      {(show('type') ||
        (show('key') && task.number) ||
        (show('priority') && task.priority) ||
        assignees.length > 0) && (
        <span className="flex h-[18px] items-center gap-1.5 text-muted">
          {show('type') && <TaskTypeIcon type={typeOf(task)} />}
          {show('key') && task.number ? (
            <span className="num font-mono text-[11.5px] text-faint">{keyOf(project, task)}</span>
          ) : null}
          {show('priority') && task.priority && <PriorityIcon priority={task.priority} />}
          <span className="flex-1" />
          {assignees.length > 0 && <AvatarStack people={assignees} size={18} />}
        </span>
      )}
      {parent && (
        <button
          type="button"
          title={`Sub-task of ${parent.title}: open it`}
          onClick={(event) => {
            event.stopPropagation();
            nest.onOpen(parent.id);
          }}
          className="-my-0.5 flex max-w-full min-w-0 items-center gap-1 self-start rounded-chip text-xs text-muted hover:text-foreground"
        >
          <TreeStructureIcon className="size-3.5 shrink-0" />
          <span className="truncate">{taskName(project, parent, 60)}</span>
        </button>
      )}
      <span className={`line-clamp-3 leading-[18px] font-medium ${isDone(project, task.status) ? 'text-muted' : ''}`}>
        {task.title}
      </span>
      {blocker && (
        <span
          className="flex min-w-0 items-center gap-1.5 text-xs text-warning"
          title={`Waiting on ${waiting.map((t) => t.title).join(', ')}`}
        >
          <ProhibitIcon className="size-3.5 shrink-0" />
          <span className="truncate">Blocked by {blocker.number ? keyOf(project, blocker) : blocker.title}</span>
          {waiting.length > 1 && <span className="num shrink-0">+{waiting.length - 1}</span>}
        </span>
      )}
      {claim && <ClaimChip claim={claim} />}
      {chips.length > 0 && <span className="flex flex-wrap gap-1">{chips}</span>}
      {agents.length > 0 && <AgentLine agents={agents} projectId={project.id} />}
      {nested.length > 0 && <NestedSubTasks project={project} task={task} subs={nested} readOnly={readOnly} />}
      <ProgressEdge progress={progress} />
    </div>
  );
}

/**
 * A card's sub-tasks, nested in it: how many are done out of all, and, opened, one line each, which opens it, drags
 * it to another column (it alone moves) and has its menu.
 */
function NestedSubTasks({
  project,
  task,
  subs,
  readOnly,
}: {
  project: Project;
  task: Task;
  subs: Task[];
  readOnly: boolean;
}) {
  const nest = useContext(NestContext);
  const { openMenu } = useOverlay();
  const open = nest.open.has(task.id);
  const count = progress(project.tasks, task.id, project);
  return (
    <div className="-mx-1.5 -mb-1 flex flex-col gap-0.5 border-t border-border pt-1.5">
      <button
        type="button"
        aria-expanded={open}
        title={open ? 'Hide its sub-tasks' : 'Show its sub-tasks'}
        onClick={(event) => {
          event.stopPropagation();
          nest.onToggle(task.id);
        }}
        className="flex h-6 items-center gap-1.5 self-start rounded-chip px-1 text-xs text-muted hover:bg-hover hover:text-foreground"
      >
        <CaretRightIcon className={`size-3 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
        Sub-tasks
        <span className="num">
          {count.done}/{count.total}
        </span>
      </button>
      {open && (
        <ul className="flex flex-col">
          {subs.map((sub) => (
            <li key={sub.id}>
              <div
                role="button"
                tabIndex={0}
                draggable={!readOnly}
                title={sub.title}
                onClick={(event) => {
                  event.stopPropagation();
                  nest.onOpen(sub.id);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  event.stopPropagation();
                  nest.onOpen(sub.id);
                }}
                onContextMenu={(event) => {
                  event.stopPropagation();
                  openMenu(event, nest.menuOf(sub));
                }}
                onDragStart={(event) => {
                  event.stopPropagation();
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', sub.title);
                  nest.onDragStart(sub.id);
                }}
                onDragEnd={nest.onDragEnd}
                className="flex h-7 min-w-0 cursor-default items-center gap-1.5 rounded-chip px-1 text-xs outline-none hover:bg-hover focus-visible:bg-hover"
              >
                <ColumnIcon project={project} status={sub.status} className="size-3.5 shrink-0" />
                {sub.number ? (
                  <span className="num shrink-0 font-mono text-[11px] text-faint">{keyOf(project, sub)}</span>
                ) : null}
                <span className={`min-w-0 truncate ${isDone(project, sub.status) ? 'text-muted line-through' : ''}`}>
                  {sub.title}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What a size chip says on hover: the size, and the points with the sub-tasks when they add some. */
export function sizeTitle(size: ReturnType<typeof sizeOf>): string {
  const own = size.own ? `Size ${size.own}` : 'No size of its own';
  return size.fromSubTasks && size.points !== null ? `${own}, ${formatPoints(size.points)} with its sub-tasks` : own;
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
