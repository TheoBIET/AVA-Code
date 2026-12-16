import {
  CaretRightIcon,
  ClockIcon,
  FlaskIcon,
  FlowArrowIcon,
  GitBranchIcon,
  NewspaperIcon,
  PackageIcon,
  PlusIcon,
  RecordIcon,
} from '@getnothing/icons';
import { useEffect, useState } from 'react';

import {
  type AgentKind,
  type Automation,
  type AutomationTemplate,
  type AutomationTrigger,
  api,
  errorMessage,
  type Precheck,
  type Project,
  type RunAccess,
  type RunPlace,
  type RunSpec,
  type TaskStatus,
} from '@/lib/api';
import {
  DAY_NAMES,
  defaultSpec,
  describePrecheck,
  describeTrigger,
  isScheduled,
  nextAfter,
  CI_FIX_PROMPT,
  PLACEHOLDERS,
  PRECHECKS,
  precheckOf,
  whenLabel,
} from '@/lib/automations';
import type { IconComponent } from '@/lib/icons';
import { optimistic } from '@/lib/optimistic';
import { ownColumn, reviewColumn, shownColumns } from '@/lib/tasks';
import { useAgents } from '@/lib/useAgents';

import { AgentMark } from './AgentMark';
import { MarkdownEditor } from './MarkdownEditor';
import { Toggle } from './SettingsParts';
import { SkeletonList } from './Skeleton';
import { Tabs } from './Tabs';
import { Button, Input } from './ui';

type When = 'schedule' | 'board' | 'manual';
type PrecheckKind = Precheck['kind'];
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

/** Each template's icon; one the page does not know yet gets the Automations icon. */
const TEMPLATE_ICONS: Record<string, IconComponent> = {
  'dependency-updates': PackageIcon,
  'issue-triage': RecordIcon,
  'flaky-tests': FlaskIcon,
  'stale-branches': GitBranchIcon,
  'daily-standup': NewspaperIcon,
};

function whenOf(trigger: AutomationTrigger): When {
  if (isScheduled(trigger)) return 'schedule';
  return trigger.kind === 'manual' ? 'manual' : 'board';
}

/**
 * Making or changing an automation: when it starts (a schedule in local time, the project's board, or only by hand),
 * the precheck that skips it when there is nothing to do, and the headless run it starts: the agent and its account,
 * model and effort, where it works, what it may do, the prompt (Markdown, with `{{placeholders}}`) and its limits. A
 * project's new automation starts from a template, or from scratch.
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
  const [status, setStatus] = useState<TaskStatus>(() =>
    // A template's default column stands for the first of its kind on a board with columns of its own.
    initial.kind === 'taskEnters' ? ownColumn(project, initial.status) : reviewColumn(project),
  );
  const [tag, setTag] = useState(initial.kind === 'taskCreated' ? (initial.tag ?? '') : '');
  const [spec, setSpec] = useState<RunSpec>(automation?.action ?? defaultSpec(home));
  const [precheckKind, setPrecheckKind] = useState<PrecheckKind>(automation?.precheck.kind ?? 'none');
  const [command, setCommand] = useState(automation?.precheck.kind === 'command' ? automation.precheck.command : '');
  // A project's new automation opens on its templates.
  const [step, setStep] = useState<'templates' | 'form'>(automation || home ? 'form' : 'templates');
  const [template, setTemplate] = useState<AutomationTemplate | null>(null);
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
  // A run by hand, or a fix for failing checks, always goes ahead.
  const checks = when !== 'manual' && trigger.kind !== 'ciFailed';
  const precheck: Precheck = checks ? precheckOf(precheckKind, command.trim()) : { kind: 'none' };
  const valid =
    name.trim() !== '' &&
    spec.prompt.trim() !== '' &&
    (trigger.kind !== 'weekly' || days.length > 0) &&
    (precheck.kind !== 'command' || precheck.command !== '');

  /** Fills the form with a template; the agent picked stays. */
  function start(from: AutomationTemplate | null) {
    setTemplate(from);
    setStep('form');
    if (!from) return;
    const t = from.trigger;
    setName(from.name);
    setWhen(whenOf(t));
    if (t.kind === 'daily' || t.kind === 'weekly' || t.kind === 'every') setEvery(t.kind);
    if (t.kind === 'daily' || t.kind === 'weekly') setAt(t.at);
    if (t.kind === 'weekly') setDays(t.days);
    if (t.kind === 'every') setHours(t.hours);
    if (t.kind === 'taskEnters') setStatus(t.status);
    if (t.kind === 'taskCreated') setTag(t.tag ?? '');
    if (t.kind === 'taskEnters' || t.kind === 'pullRequest' || t.kind === 'taskCreated' || t.kind === 'ciFailed')
      setEvent(t.kind);
    setPrecheckKind(from.precheck.kind);
    setCommand(from.precheck.kind === 'command' ? from.precheck.command : '');
    setSpec((s) => ({
      ...defaultSpec(home),
      agent: s.agent,
      account: s.account,
      place: from.place,
      access: from.access,
      effort: from.effort,
      timeoutMinutes: from.timeoutMinutes,
      retries: from.retries,
      prompt: from.prompt,
    }));
  }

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
          precheck,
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
        <header className="flex items-center gap-2 px-5 pt-5 pb-3">
          <h2 id="automation-title" className="min-w-0 flex-1 truncate text-[15px] font-semibold">
            {automation ? `Edit ${automation.name}` : `New automation ${home ? 'on Home' : `in ${project?.name}`}`}
          </h2>
          {!automation && !home && step === 'form' && (
            <Button variant="ghost" onClick={() => setStep('templates')}>
              <ClockIcon /> Templates
            </Button>
          )}
        </header>
        {step === 'templates' ? (
          <Templates onPick={start} />
        ) : (
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-4">
            {template && (
              <p className="text-xs text-faint">
                From the template <span className="text-muted">{template.name}</span>: change anything before you create
                it.
              </p>
            )}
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
                            shownColumns(project, status).map((st) => st.id),
                            e.target.value,
                            reviewColumn(project),
                          ),
                        )
                      }
                    >
                      {shownColumns(project, status).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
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
                {describeTrigger(trigger, project)}
                {next && ` · next ${whenLabel(next.getTime())}`}
                {when === 'schedule' && '. Local time; a run the Mac slept through starts once when it wakes.'}
                {when === 'board' &&
                  trigger.kind !== 'ciFailed' &&
                  '. Not again on a task while its last run there is unfinished.'}
                {trigger.kind === 'ciFailed' &&
                  '. On the pull request’s branch; at most 3 runs per commit, and 5 until the checks pass.'}
              </p>
            </fieldset>

            {checks && (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1.5 text-xs text-muted">Skip when there is nothing to do</legend>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Precheck"
                    className={FIELD}
                    value={precheckKind}
                    onChange={(e) =>
                      setPrecheckKind(
                        pick(
                          PRECHECKS.map((p) => p.kind),
                          e.target.value,
                          'none',
                        ),
                      )
                    }
                  >
                    {PRECHECKS.filter((p) => !home || !p.project).map((p) => (
                      <option key={p.kind} value={p.kind}>
                        {p.kind === 'none' ? p.label : `Only with ${p.label.toLowerCase()}`}
                      </option>
                    ))}
                  </select>
                  {precheckKind === 'command' && (
                    <Input
                      aria-label="The command that checks"
                      placeholder="test -s queue.txt"
                      spellCheck={false}
                      className="min-w-60 flex-1 font-mono text-xs"
                      value={command}
                      onChange={(e) => setCommand(e.target.value)}
                    />
                  )}
                </div>
                <p className="text-xs text-faint">
                  {PRECHECKS.find((p) => p.kind === precheckKind)?.detail}
                  {precheckKind !== 'none' &&
                    ' Checked before the agent starts, without tokens; a skip shows in Recent runs, not in the inbox. When it cannot tell, the agent runs. By hand, it always runs.'}
                </p>
              </fieldset>
            )}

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
                  .filter((p) => !p.precheck || precheck.kind !== 'none')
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
            <label className="flex items-center justify-between gap-3 text-[13px]">
              <span className="flex flex-col gap-0.5">
                <span>Resume when the limit resets</span>
                <span className="text-xs text-muted">
                  On a usage limit no other account takes over from, start again in the same folder once it resets.
                </span>
              </span>
              <Toggle
                label="Resume when the limit resets"
                on={spec.resumeOnReset ?? false}
                onChange={(resumeOnReset) => set({ resumeOnReset })}
              />
            </label>
          </div>
        )}
        <footer className="flex items-center gap-2 border-t border-border px-5 py-3">
          <span className="text-xs text-faint">Billed to your subscription, not an API key.</span>
          <Button variant="ghost" className="ml-auto" onClick={onClose}>
            Cancel
          </Button>
          {step === 'form' && (
            <Button variant="primary" disabled={!valid || busy} onClick={() => void save()}>
              {automation ? 'Save' : 'Create automation'}
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}

/** The first step of a project's new automation: a template, or a blank one. */
function Templates({ onPick }: { onPick: (template: AutomationTemplate | null) => void }) {
  const [templates, setTemplates] = useState<AutomationTemplate[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    api.automationTemplates().then(
      (list) => !gone && setTemplates(list),
      (e: unknown) => !gone && setError(errorMessage(e)),
    );
    return () => void (gone = true);
  }, []);

  const row =
    'flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none';
  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 pb-4">
      <p className="text-muted">
        Start from a template: its schedule, its precheck and its prompt, ready to change. Or start from scratch.
      </p>
      {error && <p className="text-danger">{error}</p>}
      {!templates && !error && <SkeletonList framed rows={5} label="Reading the templates" />}
      {templates && (
        <ul className="overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)] [&>*+*]:shadow-[0_-1px_0_var(--color-border)]">
          {templates.map((t) => {
            const Icon = TEMPLATE_ICONS[t.id] ?? FlowArrowIcon;
            return (
              <li key={t.id}>
                <button type="button" className={`group ${row}`} onClick={() => onPick(t)}>
                  <span className="grid size-8 shrink-0 place-items-center rounded-control bg-plate-2 text-muted">
                    <Icon className="size-4" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-medium">{t.name}</span>
                    <span className="text-xs text-muted">{t.summary}</span>
                    <span className="text-xs text-faint">
                      {[describeTrigger(t.trigger), describePrecheck(t.precheck)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <CaretRightIcon className="size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
              </li>
            );
          })}
          <li>
            <button type="button" className={`group ${row}`} onClick={() => onPick(null)}>
              <span className="grid size-8 shrink-0 place-items-center rounded-control bg-plate-2 text-muted">
                <PlusIcon className="size-4" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-medium">Start from scratch</span>
                <span className="text-xs text-muted">A schedule or a board event, and a prompt of your own.</span>
              </span>
              <CaretRightIcon className="size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100" />
            </button>
          </li>
        </ul>
      )}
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
