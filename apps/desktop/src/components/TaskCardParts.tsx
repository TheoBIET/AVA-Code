import { Check, CircleCheck, CirclePause, SlidersHorizontal } from 'lucide-react';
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

import { type AgentProcess, type CardField, type Project, type Task, type TaskFields, api } from '@/lib/api';
import { native } from '@/lib/native';
import { useSessionStates } from '@/lib/sessionActivity';
import { type TaskAgent, type TaskAgentStatus, agentsOn, elapsedLabel, taskAgents } from '@/lib/taskAgents';
import { PRIORITIES, STATUSES, TASK_TYPES, keyOf, subTasks, taskFields, typeOf } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import { useBots, useMemberStates } from '@/lib/workforce';

import { assigneeItems, useEveryone } from './Assignees';
import { type MenuItem, useOverlay } from './Overlay';
import { ProviderIcon } from './ProviderIcon';
import { useProjectEvents, useSessionsWithAgent } from './room/useRoomAgents';

/** What a board card can show, in the order of the Display panel; `on` is the default. */
export const CARD_FIELDS: { id: CardField; label: string; on: boolean }[] = [
  { id: 'key', label: 'Key', on: true },
  { id: 'type', label: 'Type', on: true },
  { id: 'priority', label: 'Priority', on: true },
  { id: 'assignees', label: 'Assignees', on: true },
  { id: 'agents', label: 'Running agents', on: true },
  { id: 'subTasks', label: 'Sub-task progress', on: true },
  { id: 'due', label: 'Due date', on: true },
  { id: 'estimate', label: 'Estimate', on: true },
  { id: 'tags', label: 'Tags', on: true },
  { id: 'links', label: 'Pull request and issue', on: true },
  { id: 'checklist', label: 'Checklist', on: false },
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
    const timer = window.setInterval(load, 15_000);
    return () => {
      live = false;
      window.clearInterval(timer);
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
  const agents = useMemo(
    () => taskAgents({ project, bots: bots ?? [], sessions, events, states, terminals, processes }),
    [project, bots, sessions, events, states, terminals, processes],
  );
  const tasks = project.tasks;
  return useCallback((taskId: string) => agentsOn(agents, tasks, taskId), [agents, tasks]);
}

/** A small arc that turns while something works; still under reduced motion. */
export function Spinner({ className = 'size-3.5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 motion-safe:animate-spin ${className}`}
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

const STATUS_LABELS: Record<TaskAgentStatus, string> = {
  working: 'working',
  waiting: 'waiting for you',
  done: 'done',
};

function StatusMark({ status }: { status: TaskAgentStatus }) {
  if (status === 'working') return <Spinner className="size-3 text-muted" />;
  if (status === 'waiting') return <CirclePause className="size-3 shrink-0 text-warning" strokeWidth={2.25} />;
  return <CircleCheck className="size-3 shrink-0 text-success" strokeWidth={2.25} />;
}

/** One agent in the pill: its state, then its provider's mark. */
function AgentMark({ agent }: { agent: TaskAgent }) {
  return (
    <span className="flex items-center gap-1">
      <StatusMark status={agent.status} />
      {agent.kind && <ProviderIcon kind={agent.kind} className="size-3" />}
    </span>
  );
}

/**
 * The agents on a task, as Orca's cards show them: a compact rounded pill, the first two with their state (an arc
 * while working, a check once done) and their provider's mark, then +N. Clicking it lists them; one opens its session.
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
        <span className="flex w-8 shrink-0 items-center gap-1" title={STATUS_LABELS[agent.status]}>
          <StatusMark status={agent.status} />
          {agent.kind && <ProviderIcon kind={agent.kind} className="size-3.5" />}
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
      className={`flex h-5 shrink-0 items-center rounded-full text-[11px] text-muted transition-colors duration-100 hover:text-foreground ${
        compact
          ? 'gap-0.5 px-0.5 hover:bg-active'
          : 'gap-1.5 border border-border bg-window px-1.5 hover:border-border-strong'
      }`}
    >
      {compact && agents[0] && <StatusMark status={agents[0].status} />}
      {shown.map((agent) => (
        <AgentMark key={agent.key} agent={agent} />
      ))}
      {compact && agents.length > 1 && <span className="tabular-nums">{agents.length}</span>}
      {!compact && agents.length > shown.length && (
        <span className="tabular-nums">+{agents.length - shown.length}</span>
      )}
    </button>
  );
}

/** The sub-tasks' progress as a 2 px bar along the card's bottom edge, inside its radius. */
export function SubTaskBar({ done, total }: { done: number; total: number }) {
  if (total === 0) return null;
  return (
    <span
      role="progressbar"
      aria-label="Sub-tasks done"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      title={`${done} of ${total} sub-tasks done`}
      className="absolute inset-x-0 bottom-0 h-0.5 bg-border"
    >
      <span className="block h-full bg-accent" style={{ width: `${(done / total) * 100}%` }} />
    </span>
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
        className="flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-[13px] text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground"
      >
        <SlidersHorizontal className="size-3.5" /> Display
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Card fields"
          className="absolute top-full right-0 z-30 mt-1.5 flex w-56 origin-top-right animate-pop flex-col rounded-lg border border-border-strong bg-panel p-1 text-[13px] shadow-[0_8px_24px_rgb(0_0_0/0.22),0_1px_3px_rgb(0_0_0/0.12)]"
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
                className="flex h-7 items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-hover focus-visible:bg-hover"
              >
                <span
                  className={`grid size-4 shrink-0 place-items-center rounded-[4px] border ${on ? 'border-accent bg-accent text-on-accent' : 'border-border-strong'}`}
                >
                  {on && <Check className="size-3" strokeWidth={3} />}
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
            className="flex h-7 items-center rounded-md px-2 text-left text-muted outline-none hover:bg-hover hover:text-foreground focus-visible:bg-hover disabled:opacity-40 disabled:hover:bg-transparent"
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
}: {
  project: Project;
  actions: ProjectActions;
  readOnly: boolean;
  onOpen: (taskId: string) => void;
}): (task: Task) => MenuItem[] {
  const { confirm } = useOverlay();
  const everyone = useEveryone(project);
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
            submenu: STATUSES.map((s) => ({
              label: s.label,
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
        ];
    return [
      { label: 'Open', onSelect: () => onOpen(task.id) },
      ...changes,
      'separator',
      ...(task.number ? [{ label: 'Copy key', hint: keyOf(project, task), onSelect: copy(keyOf(project, task)) }] : []),
      { label: 'Copy title', onSelect: copy(task.title) },
      ...(task.pullRequest ? [{ label: 'Copy pull request link', onSelect: copy(task.pullRequest) }] : []),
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
