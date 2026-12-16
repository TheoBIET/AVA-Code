import { CheckIcon, GaugeIcon, SlidersHorizontalIcon } from '@getnothing/icons';
import {
  type KeyboardEvent,
  type MouseEvent,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { useLimitHits } from '@/lib/activity';
import {
  type AgentProcess,
  type CardField,
  type Project,
  type Task,
  type TaskFields,
  type TaskSize,
  api,
} from '@/lib/api';
import { useUserSettingValue } from '@/lib/appearance';
import { foregroundInterval } from '@/lib/interval';
import { cancelResume } from '@/lib/limitResume';
import { limitLabel, resumesLabel } from '@/lib/limits';
import { native } from '@/lib/native';
import { openPull, parsePullUrl, pullLabel, pullNoun } from '@/lib/pulls';
import { useSessionStates } from '@/lib/sessionActivity';
import { openSprints, sprintDates, sprintsOn } from '@/lib/sprints';
import { type TaskAgent, type TaskAgentStatus, agentsOn, elapsedLabel, taskAgents } from '@/lib/taskAgents';
import { PRIORITIES, SIZES, TASK_TYPES, keyOf, shownColumns, subTasks, taskFields, typeOf } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import { DEFAULT_RUNTIME_KEY, defaultRuntime, useBots, useMemberStates } from '@/lib/workforce';

import { AgentMark } from './AgentMark';
import { assigneeItems, useEveryone } from './Assignees';
import { useKeepInside } from './Floating';
import { ContinueOnButton } from './LimitHandover';
import { type MenuItem, useOverlay } from './Overlay';
import { useProjectEvents, useSessionsWithAgent } from './room/useRoomAgents';
import { Button } from './ui';

/** What a board card can show, in the order of the Display panel; `on` is the default. */
export const CARD_FIELDS: { id: CardField; label: string; on: boolean }[] = [
  { id: 'key', label: 'Key', on: true },
  { id: 'type', label: 'Type', on: true },
  { id: 'priority', label: 'Priority', on: true },
  { id: 'assignees', label: 'Assignees', on: true },
  { id: 'agents', label: 'Running agents', on: true },
  { id: 'subTasks', label: 'Sub-task progress', on: true },
  { id: 'due', label: 'Due date', on: true },
  { id: 'estimate', label: 'Size', on: true },
  { id: 'tags', label: 'Tags', on: true },
  { id: 'properties', label: 'Properties', on: true },
  { id: 'links', label: 'Pull or merge request, and issue', on: true },
  { id: 'checklist', label: 'Checklist progress', on: false },
  { id: 'services', label: 'Services', on: false },
  { id: 'version', label: 'Version', on: false },
  { id: 'comments', label: 'Comments', on: false },
];

export const DEFAULT_CARD_FIELDS: CardField[] = CARD_FIELDS.filter((f) => f.on).map((f) => f.id);

/** The fields a view keeps, in the panel's order; unknown ones dropped, the defaults when it keeps none. */
export function cardFieldsOf(saved: readonly string[] | null | undefined): CardField[] {
  if (!saved) return DEFAULT_CARD_FIELDS;
  return CARD_FIELDS.filter((f) => saved.includes(f.id)).map((f) => f.id);
}

/** What the cards of the board on screen show, and the agents working on each task. */
type CardDisplay = {
  fields: ReadonlySet<CardField>;
  agentsOf: (taskId: string) => TaskAgent[];
  onOpenAgent: (agent: TaskAgent) => void;
};

export const CardDisplayContext = createContext<CardDisplay>({
  fields: new Set(DEFAULT_CARD_FIELDS),
  agentsOf: () => [],
  onOpenAgent: () => {},
});

export const useCardDisplay = () => useContext(CardDisplayContext);

/**
 * The board's focus on parent tasks, for the cards' and the rows' menus: the parents focused on, and a way to set
 * them. Null where there is no board to focus.
 */
export type FocusState = { focus: string[]; onFocus: (ids: string[]) => void };
export const FocusContext = createContext<FocusState | null>(null);

/** The agent processes on this Mac, read every 15 s: a busy one in a session's folder is working. */
function useAgentProcesses(): AgentProcess[] {
  const [processes, setProcesses] = useState<AgentProcess[]>([]);
  useEffect(() => {
    let live = true;
    const load = () =>
      api.resources().then(
        (r) => live && setProcesses(r.agents),
        () => {},
      );
    load();
    const stop = foregroundInterval(load, 15_000);
    return () => {
      live = false;
      stop();
    };
  }, []);
  return processes;
}

/** The agents on each task of the project and its sub-tasks, kept up to date while the board shows. */
export function useTaskAgents(project: Project): (taskId: string) => TaskAgent[] {
  const { bots } = useBots();
  const states = useMemberStates(native ? 60_000 : 4000);
  const events = useProjectEvents(project.id);
  const sessions = useSessionsWithAgent(project.id);
  const terminals = useSessionStates();
  const processes = useAgentProcesses();
  const runtime = defaultRuntime(project, useUserSettingValue(DEFAULT_RUNTIME_KEY));
  const agents = useMemo(
    () => taskAgents({ project, bots: bots ?? [], sessions, events, states, terminals, processes, runtime }),
    [project, bots, sessions, events, states, terminals, processes, runtime],
  );
  const tasks = project.tasks;
  return useCallback((taskId: string) => agentsOn(agents, tasks, taskId), [agents, tasks]);
}

const STATUS_LABELS: Record<TaskAgentStatus, string> = {
  working: 'working',
  waiting: 'waiting for you',
  done: 'done',
  stopped: 'stopped before finishing',
};

/** One agent on a card: its provider's logo, or its bot's face, with its state. */
function TaskAgentMark({ agent, size = 16 }: { agent: TaskAgent; size?: number }) {
  return (
    <AgentMark
      kind={agent.kind}
      bot={agent.bot}
      state={agent.status}
      size={size}
      title={`${agent.name}, ${STATUS_LABELS[agent.status]}`}
    />
  );
}

/**
 * The agents on a task: a compact rounded pill of the first two marks (their badge gives their state), then +N. Clicking it lists them; one opens its session.
 */
export function AgentsPill({
  agents,
  compact = false,
}: {
  agents: TaskAgent[];
  /** The list's rows: the most pressing state alone, then how many. */
  compact?: boolean;
}) {
  const { onOpenAgent } = useCardDisplay();
  const { openMenuAt } = useOverlay();
  if (agents.length === 0) return null;
  const shown = agents.slice(0, compact ? 0 : 2);
  const working = agents.filter((a) => a.status === 'working').length;
  const label = `${agents.length} agent${agents.length === 1 ? '' : 's'}${working ? `, ${working} working` : ''}`;

  function open(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    const items: MenuItem[] = agents.map((agent) => ({
      label: agent.name,
      hint: [agent.detail, elapsedLabel(agent.since)].filter(Boolean).join(' · '),
      mark: (
        <span className="flex w-5 shrink-0 items-center">
          <TaskAgentMark agent={agent} size={18} />
        </span>
      ),
      onSelect: () => onOpenAgent(agent),
    }));
    openMenuAt(box.left, box.bottom + 4, items);
  }

  return (
    <button
      type="button"
      aria-label={label}
      onClick={open}
      onKeyDown={(e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && e.stopPropagation()}
      onDragStart={(e) => e.preventDefault()}
      draggable={false}
      className={`flex h-6 shrink-0 items-center rounded-full text-[11px] text-muted transition-colors duration-100 hover:text-foreground ${
        compact ? 'gap-1 px-0.5 hover:bg-active' : 'gap-1.5 bg-hover px-1 hover:bg-active'
      }`}
    >
      {compact && agents[0] && <TaskAgentMark agent={agents[0]} />}
      {shown.map((agent) => (
        <TaskAgentMark key={agent.key} agent={agent} />
      ))}
      {compact && agents.length > 1 && <span className="tabular-nums">{agents.length}</span>}
      {!compact && agents.length > shown.length && (
        <span className="tabular-nums">+{agents.length - shown.length}</span>
      )}
    </button>
  );
}

/** A card's small fact (a service, a date, a count): a quiet chip on the plate's tint. */
export const CHIP =
  'inline-flex h-5 max-w-full shrink-0 items-center gap-1 rounded-chip bg-hover px-1.5 text-[11.5px] whitespace-nowrap text-muted [&_svg]:size-3 [&_svg]:shrink-0';

/** The most pressing first: an agent waiting for you, one stopped before finishing, one at work, then one done. */
const URGENCY: Record<TaskAgentStatus, number> = { waiting: 0, stopped: 1, working: 2, done: 3 };

/**
 * The agent on a card, at its foot: its mark, its name and what it does, on a line of its own under a hairline.
 * Waiting for you, the line takes the amber tint. With several agents, the most pressing shows and the others count;
 * a click opens its session, or lists them all.
 */
export function AgentLine({ agents, projectId }: { agents: TaskAgent[]; projectId: string }) {
  const { onOpenAgent } = useCardDisplay();
  const { openMenuAt } = useOverlay();
  const limits = useLimitHits();
  const sorted = [...agents].sort((a, b) => URGENCY[a.status] - URGENCY[b.status]);
  const lead = sorted[0];
  if (!lead) return null;
  // An agent stopped by a usage limit: the way on, on the card.
  const limited = sorted.find((a) => a.path && limits.has(a.path));
  const hit = limited?.path ? limits.get(limited.path) : undefined;
  if (limited && hit)
    return (
      <div
        title={hit.message}
        className="-mx-3 mt-0.5 -mb-[11px] flex min-w-0 items-center gap-2 rounded-b-plate bg-warning/10 py-1.5 pr-1.5 pl-3 text-xs text-warning shadow-[0_-1px_0_var(--color-border)]"
      >
        <GaugeIcon className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate" title={limitLabel(hit)}>
          {hit.resumesAt === null ? 'Limit hit' : resumesLabel(hit.resumesAt)}
        </span>
        {hit.resumesAt === null ? (
          <ContinueOnButton
            hit={hit}
            projectId={projectId}
            taskId={limited.taskId}
            variant="ghost"
            label="Continue"
            className="h-6 shrink-0 px-1.5 text-xs text-foreground"
          />
        ) : (
          <Button
            variant="ghost"
            className="h-6 shrink-0 px-1.5 text-xs text-foreground"
            title="Don’t resume when the limit resets"
            onClick={(event) => {
              event.stopPropagation();
              cancelResume(hit.folder);
            }}
          >
            Cancel
          </Button>
        )}
      </div>
    );
  const since = elapsedLabel(lead.since);

  const only = sorted.length === 1 ? lead : null;

  function open(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (only) return onOpenAgent(only);
    const box = event.currentTarget.getBoundingClientRect();
    openMenuAt(
      box.left,
      box.bottom + 4,
      sorted.map((agent) => ({
        label: agent.name,
        hint: [STATUS_LABELS[agent.status], agent.detail, elapsedLabel(agent.since)].filter(Boolean).join(' · '),
        mark: (
          <span className="flex w-5 shrink-0 items-center">
            <TaskAgentMark agent={agent} size={18} />
          </span>
        ),
        onSelect: () => onOpenAgent(agent),
      })),
    );
  }

  const tone = {
    waiting: 'bg-warning/10 text-warning hover:bg-warning/15',
    working: 'text-foreground hover:bg-hover',
    done: 'text-muted hover:bg-hover hover:text-foreground',
    stopped: 'bg-danger/10 text-danger hover:bg-danger/15',
  }[lead.status];
  return (
    <button
      type="button"
      onClick={open}
      onKeyDown={(e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && e.stopPropagation()}
      onDragStart={(e) => e.preventDefault()}
      draggable={false}
      title={sorted.length > 1 ? 'Show the agents on this task' : `Open ${lead.name}’s session`}
      className={`-mx-3 mt-0.5 -mb-[11px] flex min-w-0 cursor-default items-center gap-2 rounded-b-plate px-3 pt-2 pb-[9px] text-left text-xs shadow-[0_-1px_0_var(--color-border)] transition-colors duration-100 ${tone}`}
    >
      <TaskAgentMark agent={lead} size={18} />
      <span className="min-w-0 truncate">
        <span className="font-medium">{lead.name}</span> {STATUS_LABELS[lead.status]}
      </span>
      {since && <span className="num shrink-0 opacity-70">· {since}</span>}
      {sorted.length > 1 && <span className="num ml-auto shrink-0 opacity-70">+{sorted.length - 1}</span>}
    </button>
  );
}

/** The board's Display button: which fields the cards show, saved with the view. Stays open while ticking. */
export function CardFieldsButton({
  fields,
  onChange,
}: {
  fields: readonly CardField[];
  onChange: (fields: CardField[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useKeepInside<HTMLDivElement>(open);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e: globalThis.MouseEvent) => {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) setOpen(false);
    };
    const escape = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const toggle = (id: CardField) =>
    onChange(CARD_FIELDS.map((f) => f.id).filter((f) => (f === id ? !fields.includes(id) : fields.includes(f))));
  const defaults = fields.join() === DEFAULT_CARD_FIELDS.join();

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        title="Card fields"
        className="flex h-7 press items-center gap-1.5 rounded-control px-2 text-[13px] font-medium text-muted hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground"
      >
        <SlidersHorizontalIcon className="size-4 shrink-0" />
        <span className="max-[1280px]:hidden">Display</span>
      </button>
      {open && (
        <div
          ref={panel}
          role="dialog"
          aria-label="Card fields"
          className="glass absolute top-full right-0 z-30 mt-1.5 flex w-56 origin-top-right animate-lift flex-col rounded-plate p-[5px] text-[13px] glass-strong"
        >
          <span className="flex h-7 items-center px-2 text-xs text-muted">Card fields</span>
          {CARD_FIELDS.map((field) => {
            const on = fields.includes(field.id);
            return (
              <button
                key={field.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                onClick={() => toggle(field.id)}
                className="flex h-7 items-center gap-2 rounded-control px-2 text-left outline-none hover:bg-hover focus-visible:bg-hover"
              >
                <span
                  className={`grid size-4 shrink-0 place-items-center rounded-[4px] border ${on ? 'border-accent bg-accent text-on-accent' : 'border-border-strong'}`}
                >
                  {on && <CheckIcon className="size-3" variant="bold" />}
                </span>
                {field.label}
              </button>
            );
          })}
          <div role="separator" className="mx-1 my-1 h-px bg-border" />
          <button
            type="button"
            disabled={defaults}
            onClick={() => onChange(DEFAULT_CARD_FIELDS)}
            className="flex h-7 items-center rounded-control px-2 text-left text-muted outline-none hover:bg-hover hover:text-foreground focus-visible:bg-hover disabled:opacity-40 disabled:hover:bg-transparent"
          >
            Back to the defaults
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * A task's menu, the same on a board card and a list row (right click, the context-menu key or Shift+F10): open it,
 * change its status, people, type or priority, copy it, then archive or delete it, last and asked first.
 */
export function useTaskMenu({
  project,
  actions,
  readOnly,
  onOpen,
  focus,
}: {
  project: Project;
  actions: ProjectActions;
  readOnly: boolean;
  onOpen: (taskId: string) => void;
  /** The board's focus, for a menu made above the board's own FocusContext; the context's otherwise. */
  focus?: FocusState;
}): (task: Task) => MenuItem[] {
  const { confirm } = useOverlay();
  const everyone = useEveryone(project);
  const fromContext = useContext(FocusContext);
  const focusing = focus ?? fromContext;
  return (task) => {
    const save = (changes: Partial<TaskFields>) =>
      void actions.updateTask(project.id, task.id, { ...taskFields(task), ...changes });
    const assignees = task.assignees ?? [];
    const copy = (text: string) => () => void navigator.clipboard.writeText(text);
    async function remove() {
      const subs = subTasks(project.tasks, task.id).length;
      const ok = await confirm({
        title: `Delete “${task.title}”?`,
        body: subs
          ? `Its ${subs} sub-task${subs === 1 ? '' : 's'} go with it. This cannot be undone.`
          : 'This cannot be undone.',
        confirmLabel: 'Delete task',
        danger: true,
      });
      if (ok) await actions.deleteTask(project.id, task.id);
    }
    const changes: MenuItem[] = readOnly
      ? []
      : [
          'separator',
          {
            label: 'Status',
            submenu: shownColumns(project, task.status).map((s) => ({
              label: s.name,
              checked: task.status === s.id,
              onSelect: () => save({ status: s.id }),
            })),
          },
          {
            label: 'Assign',
            submenu: assigneeItems({
              everyone,
              committers: [],
              isOn: (id) => assignees.includes(id),
              onToggle: (id) =>
                save({ assignees: assignees.includes(id) ? assignees.filter((a) => a !== id) : [...assignees, id] }),
            }),
          },
          {
            label: 'Type',
            submenu: TASK_TYPES.map((t) => ({
              label: t.label,
              checked: typeOf(task) === t.id,
              onSelect: () => save({ type: t.id }),
            })),
          },
          {
            label: 'Priority',
            submenu: [
              { label: 'No priority', checked: task.priority === null, onSelect: () => save({ priority: null }) },
              ...PRIORITIES.map((p) => ({
                label: p.label,
                checked: task.priority === p.id,
                onSelect: () => save({ priority: p.id }),
              })),
            ],
          },
          { label: 'Size', submenu: sizeItems((size) => save({ size }), task.size) },
          ...(sprintsOn(project)
            ? [{ label: 'Sprint', submenu: sprintItems(project, task, (sprintId) => save({ sprintId })) }]
            : []),
        ];
    const pull = task.pullRequest ? parsePullUrl(task.pullRequest) : null;
    // A parent's sub-tasks, alone on the board; another parent's join those already there.
    const focus = focusing?.focus ?? [];
    const focusItems: MenuItem[] =
      focusing && subTasks(project.tasks, task.id).some((t) => !t.archived)
        ? [
            { label: 'Focus its sub-tasks', onSelect: () => focusing.onFocus([task.id]) },
            ...(focus.length > 0 && !focus.includes(task.id)
              ? [{ label: 'Add its sub-tasks to the focus', onSelect: () => focusing.onFocus([...focus, task.id]) }]
              : []),
          ]
        : [];
    return [
      { label: 'Open', onSelect: () => onOpen(task.id) },
      ...focusItems,
      ...(pull
        ? [
            {
              label: `Review ${pullNoun(pull.url)} ${pullLabel(pull)}`,
              onSelect: () => openPull(pull.url, project.id),
            },
          ]
        : []),
      ...changes,
      'separator',
      ...(task.number ? [{ label: 'Copy key', hint: keyOf(project, task), onSelect: copy(keyOf(project, task)) }] : []),
      { label: 'Copy title', onSelect: copy(task.title) },
      ...(task.pullRequest
        ? [{ label: `Copy ${pullNoun(task.pullRequest)} link`, onSelect: copy(task.pullRequest) }]
        : []),
      ...(task.issue ? [{ label: 'Copy issue link', onSelect: copy(task.issue) }] : []),
      ...(readOnly
        ? []
        : [
            'separator' as const,
            { label: task.archived ? 'Restore' : 'Archive', onSelect: () => save({ archived: !task.archived }) },
            { label: 'Delete task…', danger: true, onSelect: () => void remove() },
          ]),
    ];
  };
}

/** The sprints a task can be planned into, as menu items: the one under way first, then none. */
export function sprintItems(
  project: Project,
  task: Pick<Task, 'sprintId'> | null,
  onPick: (sprintId: string | null) => void,
): MenuItem[] {
  const open = openSprints(project);
  return [
    ...open.map((s) => ({
      label: s.name,
      hint: s.state === 'active' ? 'Current' : sprintDates(s),
      checked: task ? task.sprintId === s.id : undefined,
      onSelect: () => onPick(s.id),
    })),
    ...(open.length ? ['separator' as const] : []),
    { label: 'No sprint', checked: task ? !task.sprintId : undefined, onSelect: () => onPick(null) },
  ];
}

/** The sizes a task can be given, as menu items: XS to XL with what each stands for, then none. */
export function sizeItems(onPick: (size: TaskSize | null) => void, current?: TaskSize | null): MenuItem[] {
  return [
    ...SIZES.map((size) => ({
      label: size.label,
      hint: size.hint,
      checked: current === undefined ? undefined : current === size.id,
      onSelect: () => onPick(size.id),
    })),
    'separator',
    { label: 'No size', checked: current === undefined ? undefined : !current, onSelect: () => onPick(null) },
  ];
}

/**
 * How far along a task is, as a thin bar along the bottom edge of its card or row: a hairline track that fills in mint
 * from the left. Its parent must be positioned; the bar follows its rounded corners. The exact numbers are in its
 * accessible value and in a tooltip over the bottom edge.
 */
export function ProgressEdge({
  progress,
  className = '',
}: {
  progress: { done: number; total: number; label: string } | null;
  /** To move the bar onto a border its parent draws: `-bottom-px` for a row's hairline. */
  className?: string;
}) {
  if (!progress) return null;
  const { done, total, label } = progress;
  return (
    <>
      <span
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-valuetext={label}
        className={`pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit] ${className}`}
      >
        <span className="absolute inset-x-0 bottom-0 h-0.5 bg-border">
          <span
            className={`block h-full transition-[width] duration-300 ease-out ${done === total ? 'bg-success' : 'bg-success/70'}`}
            style={{ width: `${(done / total) * 100}%` }}
          />
        </span>
      </span>
      {/* The numbers on hover, over the bottom edge only: the rest of the card keeps its own tooltips. */}
      <span aria-hidden title={label} className={`absolute inset-x-0 bottom-0 h-2 ${className}`} />
    </>
  );
}
