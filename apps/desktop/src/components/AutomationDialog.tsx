import {
  CaretRightIcon,
  ClockIcon,
  FlaskIcon,
  FlowArrowIcon,
  GitBranchIcon,
  GitMergeIcon,
  NewspaperIcon,
  PackageIcon,
  PlusIcon,
  RecordIcon,
} from '@getnothing/icons';
import { useEffect, useState } from 'react';

import {
  AGENT_NAMES,
  type AgentKind,
  type Automation,
  type AutomationTemplate,
  type AutomationTrigger,
  type BoardAction,
  api,
  errorMessage,
  type Precheck,
  type Project,
  type RunAccess,
  type RunPlace,
  type ForgeOutcome,
  type RunSpec,
  type TaskStatus,
} from '@/lib/api';
import {
  DAY_NAMES,
  defaultSpec,
  describeActions,
  describePrecheck,
  describeTrigger,
  hasTask,
  isForge,
  isScheduled,
  nextAfter,
  CI_FIX_PROMPT,
  PLACEHOLDERS,
  PRECHECKS,
  precheckOf,
  whenLabel,
} from '@/lib/automations';
import { changeNoun, projectForge } from '@/lib/forge';
import type { IconComponent } from '@/lib/icons';
import { optimistic } from '@/lib/optimistic';
import { ownColumn, reviewColumn, shownColumns } from '@/lib/tasks';
import { useAccounts } from '@/lib/useAccounts';
import { useAgents } from '@/lib/useAgents';
import { type RuleTemplate, ruleTemplates } from '@/lib/workflowRules';
import { useBots } from '@/lib/workforce';

import { AgentMark } from './AgentMark';
import { actionReady, assigneeName, BoardActionsField } from './BoardActionsField';
import { MarkdownEditor } from './MarkdownEditor';
import { ModelField } from './ModelField';
import { Toggle } from './SettingsParts';
import { SkeletonList } from './Skeleton';
import { Tabs } from './Tabs';
import { Button, Input } from './ui';

type When = 'schedule' | 'board' | 'forge' | 'manual';
type PrecheckKind = Precheck['kind'];
type Every = (typeof EVERIES)[number];
type BoardEvent = (typeof EVENTS)[number];
type ForgeEvent = (typeof FORGE_EVENTS)[number];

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

/** What the model field suggests for each agent. */
const MODEL_HINTS: Partial<Record<AgentKind, string>> = {
  claude: 'Model: default, or opus, sonnet…',
  codex: 'Model: default, or gpt-5.5…',
};

/** The agents that run headless. */
const HEADLESS_AGENTS: AgentKind[] = ['claude', 'codex', 'opencode', 'kilo'];
const EVERIES = ['daily', 'weekly', 'every'] as const;
const EVENTS = ['taskEnters', 'pullRequest', 'taskCreated', 'ciFailed'] as const;
const FORGE_EVENTS = ['pullMerged', 'pullClosed', 'pipeline', 'tagged', 'released', 'deployed'] as const;
const OUTCOMES = ['succeeded', 'failed'] as const;

/** The trigger the dialog's fields say: the schedule's, the board event's, the forge's, or by hand. */
function triggerOf(
  when: When,
  fields: { every: AutomationTrigger; board: AutomationTrigger; forge: AutomationTrigger },
): AutomationTrigger {
  if (when === 'manual') return { kind: 'manual' };
  if (when === 'forge') return fields.forge;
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
  if (isForge(trigger)) return 'forge';
  return trigger.kind === 'manual' ? 'manual' : 'board';
}

/**
 * Making or changing an automation: when it starts (a schedule in local time, the project's board, the forge's word on
 * a task's pull request, or only by hand), what it changes on the task's board (a workflow rule: a column, a tag,
 * someone assigned, a comment), and the headless run it starts, if any: the precheck that skips it when there is
 * nothing to do, the agent and its account, model and effort, where it works, what it may do, the prompt (Markdown,
 * with `{{placeholders}}`) and its limits. A project's new automation starts from a template, or from scratch.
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
  const [forgeEvent, setForgeEvent] = useState<ForgeEvent>(pick(FORGE_EVENTS, initial.kind, 'pullMerged'));
  const [outcome, setOutcome] = useState<ForgeOutcome>(
    initial.kind === 'pipeline' || initial.kind === 'deployed' ? initial.outcome : 'succeeded',
  );
  const [environment, setEnvironment] = useState(initial.kind === 'deployed' ? initial.environment : 'staging');
  const [boardActions, setBoardActions] = useState<BoardAction[]>(automation?.boardActions ?? []);
  const [runAgent, setRunAgent] = useState(automation?.runAgent ?? true);
  const [spec, setSpec] = useState<RunSpec>(automation?.action ?? defaultSpec(home));
  const [precheckKind, setPrecheckKind] = useState<PrecheckKind>(automation?.precheck.kind ?? 'none');
  const [command, setCommand] = useState(automation?.precheck.kind === 'command' ? automation.precheck.command : '');
  // A project's new automation opens on its templates.
  const [step, setStep] = useState<'templates' | 'form'>(automation || home ? 'form' : 'templates');
  const [template, setTemplate] = useState<AutomationTemplate | null>(null);
  const [ruleName, setRuleName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { overview } = useAgents();
  const hasGitHub = useAccounts().accounts.some((a) => a.forge === 'github');
  // The forge's own word where the project lives on one: "merge request" on GitLab.
  const pr = changeNoun(project ? projectForge(project) : null);
  const { bots } = useBots();
  const who = assigneeName(project, bots ?? []);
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
  const forgeEvents: Record<ForgeEvent, AutomationTrigger> = {
    pullMerged: { kind: 'pullMerged' },
    pullClosed: { kind: 'pullClosed' },
    pipeline: { kind: 'pipeline', outcome },
    tagged: { kind: 'tagged' },
    released: { kind: 'released' },
    deployed: { kind: 'deployed', environment: environment.trim(), outcome },
  };
  const trigger = triggerOf(when, { every: schedules[every], board: events[event], forge: forgeEvents[forgeEvent] });
  const next = isScheduled(trigger) ? nextAfter(trigger, new Date()) : null;
  // Board changes need a task; a schedule or a run by hand has none, so it always runs an agent.
  const onTask = hasTask(trigger);
  const actions = onTask ? boardActions : [];
  const runs = runAgent || !onTask;
  // A run by hand, or a fix for failing checks, always goes ahead.
  const checks = runs && when !== 'manual' && trigger.kind !== 'ciFailed';
  const precheck: Precheck = checks ? precheckOf(precheckKind, command.trim()) : { kind: 'none' };
  const valid =
    name.trim() !== '' &&
    (!runs || spec.prompt.trim() !== '') &&
    (runs || actions.length > 0) &&
    actions.every(actionReady) &&
    (trigger.kind !== 'deployed' || trigger.environment !== '') &&
    (trigger.kind !== 'weekly' || days.length > 0) &&
    (precheck.kind !== 'command' || precheck.command !== '');

  /** Fills the form with a workflow rule: its forge event and its move, no agent. */
  function startRule(rule: RuleTemplate) {
    setTemplate(null);
    setRuleName(rule.name);
    setStep('form');
    setName(rule.name);
    setWhen('forge');
    const t = rule.trigger;
    setForgeEvent(pick(FORGE_EVENTS, t.kind, 'pullMerged'));
    if (t.kind === 'deployed') setEnvironment(t.environment);
    if (t.kind === 'deployed' || t.kind === 'pipeline') setOutcome(t.outcome);
    setBoardActions(rule.boardActions);
    setRunAgent(false);
  }

  /** Fills the form with a template; the agent picked stays. */
  function start(from: AutomationTemplate | null) {
    setTemplate(from);
    setRuleName(null);
    setStep('form');
    setBoardActions([]);
    setRunAgent(true);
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
          boardActions: actions,
          runAgent: runs,
        }),
      error: 'Couldn’t save the automation',
    });
    setBusy(false);
    if (ok) onSaved();
  }

  const whenOptions = [
    { id: 'schedule' as const, label: 'On a schedule' },
    ...(home
      ? []
      : [
          { id: 'board' as const, label: 'When the board moves' },
          { id: 'forge' as const, label: 'When the code ships' },
        ]),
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
          <Templates project={project} onPick={start} onPickRule={startRule} />
        ) : (
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-4">
            {(template ?? ruleName) && (
              <p className="text-xs text-faint">
                From the template <span className="text-muted">{template?.name ?? ruleName}</span>: change anything
                before you create it.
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
              <Tabs
                label="When"
                value={when}
                options={whenOptions}
                onChange={(next) => {
                  setWhen(next);
                  // The forge's events mostly move tasks: a rule, until a prompt says otherwise.
                  if (next === 'forge' && !spec.prompt.trim()) setRunAgent(false);
                }}
                className="self-start"
              />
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
                    <option value="pullRequest">A task gets a {pr}</option>
                    <option value="taskCreated">A task is created</option>
                    <option value="ciFailed">CI fails on a task’s {pr}</option>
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
              {when === 'forge' && (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Event"
                    className={FIELD}
                    value={forgeEvent}
                    onChange={(e) => setForgeEvent(pick(FORGE_EVENTS, e.target.value, 'pullMerged'))}
                  >
                    <option value="pullMerged">A task’s {pr} is merged</option>
                    <option value="pullClosed">A task’s {pr} is closed unmerged</option>
                    <option value="pipeline">The merge’s pipeline ends</option>
                    <option value="tagged">A tag holds the merge</option>
                    <option value="released">A release holds the merge</option>
                    <option value="deployed">A deployment holding the merge ends</option>
                  </select>
                  {forgeEvent === 'deployed' && (
                    <Input
                      aria-label="Environment"
                      placeholder="staging"
                      className="w-36"
                      value={environment}
                      onChange={(e) => setEnvironment(e.target.value)}
                    />
                  )}
                  {(forgeEvent === 'pipeline' || forgeEvent === 'deployed') && (
                    <select
                      aria-label="Outcome"
                      className={FIELD}
                      value={outcome}
                      onChange={(e) => setOutcome(pick(OUTCOMES, e.target.value, 'succeeded'))}
                    >
                      <option value="succeeded">and succeeds</option>
                      <option value="failed">and fails</option>
                    </select>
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
                  `. On the ${pr}’s branch; at most 3 runs per commit, and 5 until the checks pass.`}
                {when === 'forge' &&
                  '. GitHub through gh, GitLab once its account is connected in Settings; only what happens after the rule is made, and after the merge, what holds it.'}
              </p>
            </fieldset>

            {onTask && (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1.5 text-xs text-muted">Then, on the board</legend>
                <BoardActionsField project={project} actions={boardActions} onChange={setBoardActions} />
                <p className="text-xs text-faint">
                  {actions.length > 0
                    ? `It ${describeActions(actions, project, who)}: on the task, in this order, as “Automation” in its activity.`
                    : 'Nothing changes on the board.'}
                </p>
              </fieldset>
            )}

            {onTask && (
              <label className="flex items-center justify-between gap-3 text-[13px]">
                <span className="flex flex-col gap-0.5">
                  <span>Start an agent too</span>
                  <span className="text-xs text-muted">
                    {runAgent
                      ? 'A headless run of your own agent (Claude Code, Codex, OpenCode or Kilo), after the board changes.'
                      : 'Off: a workflow rule, no agent and no tokens.'}
                  </span>
                </span>
                <Toggle label="Start an agent too" on={runAgent} onChange={setRunAgent} />
              </label>
            )}

            {runs && (
              <>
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
                        {PRECHECKS.filter((p) => !home || !p.project).map((p) => {
                          // GitHub's issues need a GitHub account: offered, but not taken, without one.
                          const blocked = p.kind === 'newIssues' && !hasGitHub && precheckKind !== p.kind;
                          const label = p.kind === 'none' ? p.label : `Only with ${lowerFirst(p.label)}`;
                          return (
                            <option key={p.kind} value={p.kind} disabled={blocked}>
                              {blocked ? `${label} (connect GitHub in Settings)` : label}
                            </option>
                          );
                        })}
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
                        {AGENT_NAMES[kind]}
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
                    <ModelField
                      kind={spec.agent}
                      projectId={projectId}
                      label="Model"
                      placeholder={MODEL_HINTS[spec.agent] ?? 'Model: provider/model'}
                      className="w-60"
                      value={spec.model}
                      onSave={(model) => set({ model })}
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
                      title={trigger.kind === 'ciFailed' ? `A fix works on the ${pr}’s branch` : undefined}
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
                          {trigger.kind === 'ciFailed' && p.id === 'session' ? `The ${pr}’s branch` : p.label}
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
                    {PLACEHOLDERS.filter((p) => !p.task || when === 'board' || when === 'forge' || when === 'manual')
                      .filter((p) => !p.ci || trigger.kind === 'ciFailed')
                      .filter((p) => !p.forge || when === 'forge')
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
              </>
            )}
          </div>
        )}
        <footer className="flex items-center gap-2 border-t border-border px-5 py-3">
          <span className="text-xs text-faint">
            {runs ? 'Billed to your subscription, not an API key.' : 'No agent: nothing is billed.'}
          </span>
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

/** The first step of a project's new automation: a workflow rule its board can take, a template, or a blank one. */
function Templates({
  project,
  onPick,
  onPickRule,
}: {
  project: Project | null;
  onPick: (template: AutomationTemplate | null) => void;
  onPickRule: (rule: RuleTemplate) => void;
}) {
  const rules = ruleTemplates(project);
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
      {rules.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-xs text-muted">Workflow rules: the forge moves tasks along your columns, no agent</h3>
          <ul className="overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)] [&>*+*]:shadow-[0_-1px_0_var(--color-border)]">
            {rules.map((rule) => (
              <li key={rule.id}>
                <button type="button" className={`group ${row}`} onClick={() => onPickRule(rule)}>
                  <span className="grid size-8 shrink-0 place-items-center rounded-control bg-plate-2 text-muted">
                    <GitMergeIcon className="size-4" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-medium">{rule.name}</span>
                    <span className="text-xs text-muted">{rule.summary}</span>
                  </span>
                  <CaretRightIcon className="size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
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
                      {[describeTrigger(t.trigger, project), describePrecheck(t.precheck)].filter(Boolean).join(' · ')}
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

/** "New GitHub issues" as "new GitHub issues": the first letter only, the brand kept. */
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
