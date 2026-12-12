import { useEffect, useState } from 'react';

import {
  type AgentKind,
  type Automation,
  type AutomationTrigger,
  api,
  type Project,
  type RunAccess,
  type RunPlace,
  type RunSpec,
  type TaskStatus,
} from '@/lib/api';
import {
  DAY_NAMES,
  defaultSpec,
  describeTrigger,
  isScheduled,
  nextAfter,
  CI_FIX_PROMPT,
  PLACEHOLDERS,
  whenLabel,
} from '@/lib/automations';
import { optimistic } from '@/lib/optimistic';
import { STATUSES } from '@/lib/tasks';
import { useAgents } from '@/lib/useAgents';

import { AgentMark } from './AgentMark';
import { MarkdownEditor } from './MarkdownEditor';
import { Toggle } from './SettingsParts';
import { Tabs } from './Tabs';
import { Button, Input } from './ui';

type When = 'schedule' | 'board' | 'manual';
type Every = (typeof EVERIES)[number];
type BoardEvent = (typeof EVENTS)[number];

const FIELD =
  'h-8 rounded-control border border-border-strong bg-panel px-2 text-[13px] focus:border-accent focus:outline-none';

const PLACES: { id: RunPlace; label: string; home: boolean }[] = [
  { id: 'project', label: 'The project’s folder', home: false },
  { id: 'session', label: 'A new session (its own branch)', home: false },
  { id: 'vault', label: 'The memory vault', home: true },
  { id: 'home', label: 'Your home folder', home: true },
];

const ACCESS: { id: RunAccess; label: string }[] = [
  { id: 'readOnly', label: 'Read only' },
  { id: 'edit', label: 'Edit files in its folder' },
  { id: 'full', label: 'Run commands too, without asking' },
];

/** The option a select's value names, or `fallback`: the DOM gives a string. */
function pick<T extends string>(options: readonly T[], value: string, fallback: T): T {
  return options.find((o) => o === value) ?? fallback;
}

/** The agents that run headless. */
const HEADLESS_AGENTS: AgentKind[] = ['claude', 'codex'];
const EVERIES = ['daily', 'weekly', 'every'] as const;
const EVENTS = ['taskEnters', 'pullRequest', 'taskCreated', 'ciFailed'] as const;

/** The trigger the dialog's fields say: the schedule's, the board event's, or by hand. */
function triggerOf(when: When, fields: { every: AutomationTrigger; board: AutomationTrigger }): AutomationTrigger {
  if (when === 'manual') return { kind: 'manual' };
  return when === 'board' ? fields.board : fields.every;
}

function whenOf(trigger: AutomationTrigger): When {
  if (isScheduled(trigger)) return 'schedule';
  return trigger.kind === 'manual' ? 'manual' : 'board';
}

/**
 * Making or changing an automation: when it starts (a schedule in local time, the project's board, or only by hand)
 * and the headless run it starts: the agent and its account, model and effort, where it works, what it may do, the
 * prompt (Markdown, with `{{placeholders}}`) and its limits.
 */
export function AutomationDialog({
  automation,
  project,
  onClose,
  onSaved,
}: {
  automation: Automation | null;
  /** Null: one of Home's. */
  project: Project | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  // An automation of a project edited from Home stays the project's.
  const projectId = automation ? automation.projectId : (project?.id ?? null);
  const home = projectId === null;
  const initial = automation?.trigger ?? { kind: 'daily', at: '09:00' };
  const [name, setName] = useState(automation?.name ?? '');
  const [when, setWhen] = useState<When>(whenOf(initial));
  const [every, setEvery] = useState<Every>(pick(EVERIES, initial.kind, 'daily'));
  const [at, setAt] = useState(initial.kind === 'daily' || initial.kind === 'weekly' ? initial.at : '09:00');
  const [days, setDays] = useState<number[]>(initial.kind === 'weekly' ? initial.days : [0, 1, 2, 3, 4]);
  const [hours, setHours] = useState(initial.kind === 'every' ? initial.hours : 6);
  const [event, setEvent] = useState<BoardEvent>(
    initial.kind === 'pullRequest' || initial.kind === 'taskCreated' || initial.kind === 'ciFailed'
      ? initial.kind
      : 'taskEnters',
  );
  const [status, setStatus] = useState<TaskStatus>(initial.kind === 'taskEnters' ? initial.status : 'inReview');
  const [tag, setTag] = useState(initial.kind === 'taskCreated' ? (initial.tag ?? '') : '');
  const [spec, setSpec] = useState<RunSpec>(automation?.action ?? defaultSpec(home));
  const [busy, setBusy] = useState(false);
  const { overview } = useAgents();
  const accounts = overview?.agents.find((a) => a.kind === spec.agent)?.accounts ?? [];
  const set = (patch: Partial<RunSpec>) => setSpec((s) => ({ ...s, ...patch }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const schedules: Record<Every, AutomationTrigger> = {
    daily: { kind: 'daily', at },
    weekly: { kind: 'weekly', at, days },
    every: { kind: 'every', hours },
  };
  const events: Record<BoardEvent, AutomationTrigger> = {
    taskEnters: { kind: 'taskEnters', status },
    pullRequest: { kind: 'pullRequest' },
    taskCreated: { kind: 'taskCreated', tag: tag.trim() || null },
    ciFailed: { kind: 'ciFailed' },
  };
  const trigger = triggerOf(when, { every: schedules[every], board: events[event] });
  const next = isScheduled(trigger) ? nextAfter(trigger, new Date()) : null;
  const valid = name.trim() !== '' && spec.prompt.trim() !== '' && (trigger.kind !== 'weekly' || days.length > 0);

  async function save() {
    setBusy(true);
    const ok = await optimistic({
      call: () =>
        api.saveAutomation({
          id: automation?.id ?? null,
          name,
          projectId,
          enabled: automation?.enabled ?? true,
          trigger,
          // A fix works on the pull request's branch, whatever was picked before.
          action: trigger.kind === 'ciFailed' ? { ...spec, place: 'session' } : spec,
        }),
      error: 'Couldn’t save the automation',
    });
    setBusy(false);
    if (ok) onSaved();
  }

  const whenOptions = [
    { id: 'schedule' as const, label: 'On a schedule' },
    ...(home ? [] : [{ id: 'board' as const, label: 'When the board moves' }]),
    { id: 'manual' as const, label: 'By hand' },
  ];

  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="automation-title"
        className="glass relative flex max-h-[88vh] w-full max-w-xl animate-sheet flex-col rounded-sheet glass-strong"
      >
        <h2 id="automation-title" className="px-5 pt-5 pb-3 text-[15px] font-semibold">
          {automation ? `Edit ${automation.name}` : `New automation ${home ? 'on Home' : `in ${project?.name}`}`}
        </h2>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">Name</span>
            <Input
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- a new automation starts with its name
              autoFocus={!automation}
              placeholder="Dependency check"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-xs text-muted">When</legend>
            <Tabs label="When" value={when} options={whenOptions} onChange={setWhen} className="self-start" />
            {when === 'schedule' && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="How often"
                  className={FIELD}
                  value={every}
                  onChange={(e) => setEvery(pick(EVERIES, e.target.value, 'daily'))}
                >
                  <option value="daily">Every day</option>
                  <option value="weekly">On some days</option>
                  <option value="every">Every few hours</option>
                </select>
                {every !== 'every' && (
                  <Input
                    type="time"
                    aria-label="At"
                    className="num w-28"
                    value={at}
                    onChange={(e) => setAt(e.target.value)}
                  />
                )}
                {every === 'every' && (
                  <label className="flex items-center gap-2 text-muted">
                    every
                    <Input
                      type="number"
                      min={1}
                      max={168}
                      aria-label="Hours"
                      className="num w-20"
                      value={hours}
                      onChange={(e) => setHours(Math.max(1, Math.min(168, Number(e.target.value) || 1)))}
                    />
                    hours
                  </label>
                )}
                {every === 'weekly' && (
                  <div className="flex gap-1" role="group" aria-label="Days">
                    {DAY_NAMES.map((day, i) => {
                      const on = days.includes(i);
                      return (
                        <button
                          key={day}
                          type="button"
                          aria-pressed={on}
                          onClick={() => setDays(on ? days.filter((d) => d !== i) : [...days, i])}
                          className={`h-7 press rounded-chip px-2 text-xs ${on ? 'bg-accent text-on-accent' : 'text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)] hover:bg-hover'}`}
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {when === 'board' && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Event"
                  className={FIELD}
                  value={event}
                  onChange={(e) => {
                    const next = pick(EVENTS, e.target.value, 'taskEnters');
                    setEvent(next);
                    // A fix needs to run the tests and push: it starts from the standard request.
                    if (next === 'ciFailed' && !spec.prompt.trim()) set({ prompt: CI_FIX_PROMPT, access: 'full' });
                  }}
                >
                  <option value="taskEnters">A task enters a column</option>
                  <option value="pullRequest">A task gets a pull request</option>
                  <option value="taskCreated">A task is created</option>
                  <option value="ciFailed">CI fails on a task’s pull request</option>
                </select>
                {event === 'taskEnters' && (
                  <select
                    aria-label="Column"
                    className={FIELD}
                    value={status}
                    onChange={(e) =>
                      setStatus(
                        pick(
                          STATUSES.map((st) => st.id),
                          e.target.value,
                          'inReview',
                        ),
                      )
                    }
                  >
                    {STATUSES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                )}
                {event === 'taskCreated' && (
                  <Input
                    aria-label="With the tag"
                    placeholder="With the tag (any)"
                    className="w-44"
                    value={tag}
                    onChange={(e) => setTag(e.target.value)}
                  />
                )}
              </div>
            )}
            <p className="text-xs text-faint">
              {describeTrigger(trigger)}
              {next && ` · next ${whenLabel(next.getTime())}`}
              {when === 'schedule' && '. Local time; a run the Mac slept through starts once when it wakes.'}
              {when === 'board' &&
                trigger.kind !== 'ciFailed' &&
                '. Not again on a task while its last run there is unfinished.'}
              {trigger.kind === 'ciFailed' &&
                '. On the pull request’s branch; at most 3 runs per commit, and 5 until the checks pass.'}
            </p>
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-xs text-muted">Agent</legend>
            <div className="flex flex-wrap items-center gap-2">
              {HEADLESS_AGENTS.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={spec.agent === kind}
                  onClick={() => set({ agent: kind, account: null, model: null, effort: null })}
                  className={`flex h-8 press items-center gap-2 rounded-control px-2.5 text-[13px] ${
                    spec.agent === kind
                      ? 'selected font-medium'
                      : 'text-muted shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-hover'
                  }`}
                >
                  <AgentMark kind={kind} size={16} />
                  {kind === 'claude' ? 'Claude Code' : 'Codex'}
                </button>
              ))}
              <select
                aria-label="Account"
                className={FIELD}
                value={spec.account ?? ''}
                onChange={(e) => set({ account: e.target.value || null })}
              >
                <option value="">{home ? 'The active account' : 'The project’s account'}</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.email ?? a.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="Model"
                placeholder={
                  spec.agent === 'claude' ? 'Model: default, or opus, sonnet…' : 'Model: default, or gpt-5.5…'
                }
                className="w-60"
                value={spec.model ?? ''}
                onChange={(e) => set({ model: e.target.value || null })}
              />
              <select
                aria-label="Effort"
                className={FIELD}
                value={spec.effort ?? ''}
                onChange={(e) => set({ effort: e.target.value || null })}
              >
                <option value="">Default effort</option>
                <option value="low">Low effort</option>
                <option value="medium">Medium effort</option>
                <option value="high">High effort</option>
              </select>
            </div>
          </fieldset>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs text-muted">Works in</span>
              <select
                className={FIELD}
                disabled={trigger.kind === 'ciFailed'}
                title={trigger.kind === 'ciFailed' ? 'A fix works on the pull request’s branch' : undefined}
                value={trigger.kind === 'ciFailed' ? 'session' : spec.place}
                onChange={(e) =>
                  set({
                    place: pick(
                      PLACES.map((p) => p.id),
                      e.target.value,
                      spec.place,
                    ),
                  })
                }
              >
                {PLACES.filter((p) => p.home === home || (p.id === 'vault' && !home)).map((p) => (
                  <option key={p.id} value={p.id}>
                    {trigger.kind === 'ciFailed' && p.id === 'session' ? 'The pull request’s branch' : p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs text-muted">May</span>
              <select
                className={FIELD}
                value={spec.access}
                onChange={(e) =>
                  set({
                    access: pick(
                      ACCESS.map((a) => a.id),
                      e.target.value,
                      spec.access,
                    ),
                  })
                }
              >
                {ACCESS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">What the agent does</span>
            <div className="min-h-32 rounded-control px-3 py-2 shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
              <MarkdownEditor
                label="What the agent does"
                placeholder="Self-contained: it starts from scratch each time, and nobody is there to answer."
                value={spec.prompt}
                onChange={(prompt) => set({ prompt })}
              />
            </div>
            <p className="text-xs text-faint">
              {PLACEHOLDERS.filter((p) => !p.task || when === 'board' || when === 'manual')
                .filter((p) => !p.ci || trigger.kind === 'ciFailed')
                .filter((p) => !home || !p.name.startsWith('project'))
                .map((p) => (
                  <span key={p.name} title={p.detail} className="mr-2 font-mono">
                    {`{{${p.name}}}`}
                  </span>
                ))}
            </p>
          </div>

          <fieldset className="grid grid-cols-4 gap-2">
            <legend className="mb-1.5 text-xs text-muted">Limits</legend>
            <Limit
              label="Minutes"
              value={spec.timeoutMinutes}
              placeholder="30"
              onChange={(timeoutMinutes) => set({ timeoutMinutes })}
            />
            <Limit
              label="Retries"
              value={spec.retries}
              placeholder="0"
              max={3}
              onChange={(retries) => set({ retries: retries ?? 0 })}
            />
            <Limit
              label="Turns"
              value={spec.maxTurns}
              placeholder={spec.agent === 'claude' ? 'Any' : 'Claude only'}
              disabled={spec.agent !== 'claude'}
              onChange={(maxTurns) => set({ maxTurns })}
            />
            <Limit
              label="Budget, $"
              value={spec.maxBudgetUsd}
              placeholder={spec.agent === 'claude' ? 'Any' : 'Claude only'}
              disabled={spec.agent !== 'claude'}
              step={0.5}
              onChange={(maxBudgetUsd) => set({ maxBudgetUsd })}
            />
          </fieldset>
          <label className="flex items-center justify-between gap-3 text-[13px]">
            <span className="flex flex-col gap-0.5">
              <span>Fall back to another account</span>
              <span className="text-xs text-muted">
                On a usage limit, go on at once with another account, or the other agent, in the same folder.
              </span>
            </span>
            <Toggle
              label="Fall back to another account"
              on={spec.fallback ?? false}
              onChange={(fallback) => set({ fallback })}
            />
          </label>
        </div>
        <footer className="flex items-center gap-2 border-t border-border px-5 py-3">
          <span className="text-xs text-faint">Billed to your subscription, not an API key.</span>
          <Button variant="ghost" className="ml-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => void save()}>
            {automation ? 'Save' : 'Create automation'}
          </Button>
        </footer>
      </div>
    </div>
  );
}

function Limit({
  label,
  value,
  placeholder,
  onChange,
  disabled = false,
  max,
  step = 1,
}: {
  label: string;
  value: number | null;
  placeholder: string;
  onChange: (value: number | null) => void;
  disabled?: boolean;
  max?: number;
  step?: number;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-faint">{label}</span>
      <Input
        type="number"
        min={0}
        max={max}
        step={step}
        disabled={disabled}
        placeholder={placeholder}
        className="num"
        value={disabled || value === null ? '' : value}
        onChange={(e) => {
          const n = e.target.value === '' ? null : Number(e.target.value);
          if (n === null || Number.isNaN(n)) onChange(null);
          else onChange(max === undefined ? n : Math.min(max, n));
        }}
      />
    </label>
  );
}
