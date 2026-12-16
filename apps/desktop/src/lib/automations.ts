import { AGENT_NAMES } from '@ava/ui/types.ts';

import type {
  AutomationTemplate,
  AutomationTrigger,
  BoardAction,
  Project,
  Precheck,
  Run,
  RunAccess,
  RunPlace,
  RunSpec,
  RunStatus,
} from './api';
import { changeNoun, projectForge } from './forge';
import { formatDuration } from './format';
import { statusLabel } from './tasks';

/**
 * Automations and headless runs (automations.rs, runs.rs) in words: their triggers, when they run next, their states.
 * The lists themselves come from `useAutomations`.
 */

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  timedOut: 'Timed out',
  cancelled: 'Cancelled',
  skipped: 'Skipped',
};

/** Its colour (a token), always shown with its word. */
export const RUN_STATUS_TONES: Record<RunStatus, string> = {
  queued: 'text-muted',
  running: 'text-accent-text',
  done: 'text-success',
  failed: 'text-danger',
  timedOut: 'text-warning',
  cancelled: 'text-faint',
  skipped: 'text-faint',
};

export const finished = (status: RunStatus) => status !== 'queued' && status !== 'running';

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * "Every day at 03:00", "Weekdays at 07:30", "When a task enters In review". A task's change is the project's forge's
 * word (a merge request on GitLab), "pull or merge request" when it is not known.
 */
export function describeTrigger(
  trigger: AutomationTrigger,
  project?: (Pick<Project, 'workflow'> & Partial<Pick<Project, 'services' | 'org'>>) | null,
): string {
  const pr = changeNoun(project?.services ? projectForge({ services: project.services, org: project.org }) : null);
  switch (trigger.kind) {
    case 'daily':
      return `Every day at ${trigger.at}`;
    case 'weekly': {
      const days = [...trigger.days].sort((a, b) => a - b);
      const key = days.join('');
      const named: Record<string, string> = { '01234': 'Weekdays', '56': 'Weekends', '': 'No day' };
      const which = named[key] ?? days.map((d) => DAY_NAMES[d] ?? '').join(', ');
      return `${which} at ${trigger.at}`;
    }
    case 'every':
      return trigger.hours === 1 ? 'Every hour' : `Every ${trigger.hours} hours`;
    case 'taskEnters':
      return `When a task enters ${statusLabel(project, trigger.status)}`;
    case 'pullRequest':
      return `When a task gets a ${pr}`;
    case 'taskCreated':
      return trigger.tag ? `When a task tagged “${trigger.tag}” is created` : 'When a task is created';
    case 'ciFailed':
      return `When CI fails on a task’s ${pr}`;
    case 'manual':
      return 'When started by hand';
    case 'pullMerged':
      return `When a task’s ${pr} is merged`;
    case 'pullClosed':
      return `When a task’s ${pr} is closed without a merge`;
    case 'tagged':
      return 'When a tag holds a task’s merge';
    case 'released':
      return 'When a release holds a task’s merge';
    case 'pipeline':
      return `When the merge’s pipeline ${trigger.outcome === 'succeeded' ? 'passes' : 'fails'}`;
    case 'deployed':
      return `When a deployment to ${trigger.environment || '…'} ${trigger.outcome === 'succeeded' ? 'succeeds' : 'fails'}`;
  }
}

/** The triggers the forge says (forge.rs): about a task's pull request, during its review and after its merge. */
export const isForge = (trigger: AutomationTrigger) =>
  trigger.kind === 'pullMerged' ||
  trigger.kind === 'pullClosed' ||
  trigger.kind === 'tagged' ||
  trigger.kind === 'released' ||
  trigger.kind === 'pipeline' ||
  trigger.kind === 'deployed';

/** Whether the trigger is about a task, which board actions then change (automations.rs `has_task`). */
export const hasTask = (trigger: AutomationTrigger) =>
  isForge(trigger) ||
  trigger.kind === 'taskEnters' ||
  trigger.kind === 'pullRequest' ||
  trigger.kind === 'taskCreated' ||
  trigger.kind === 'ciFailed';

/** "moves it to Waiting for tag, tags it “shipped”, comments": the board actions in words; `who` names an assignee. */
export function describeActions(
  actions: BoardAction[] | undefined,
  project: Pick<Project, 'workflow'> | null | undefined,
  who: (id: string) => string = (id) => (id === 'you' ? 'you' : 'someone'),
): string | null {
  const words = (actions ?? []).map((action) => {
    switch (action.kind) {
      case 'move':
        return `moves it to ${statusLabel(project, action.status)}`;
      case 'addTag':
        return `tags it “${action.tag}”`;
      case 'removeTag':
        return `removes “${action.tag}”`;
      case 'assign':
        return `assigns ${who(action.assignee)}`;
      case 'comment':
        return 'comments';
    }
  });
  return words.length ? words.join(', ') : null;
}

export const isScheduled = (trigger: AutomationTrigger) =>
  trigger.kind === 'daily' || trigger.kind === 'weekly' || trigger.kind === 'every';

function atTime(day: Date, at: string): Date | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(at.trim());
  if (!match) return null;
  const [h, m] = [Number(match[1]), Number(match[2])];
  if (h > 23 || m > 59) return null;
  const time = new Date(day);
  time.setHours(h, m, 0, 0);
  return time;
}

/**
 * The first time strictly after `after` the schedule is due, in local time (automations.rs `next_after`, for the
 * browser demo and to preview a schedule while it is edited).
 */
export function nextAfter(trigger: AutomationTrigger, after: Date): Date | null {
  switch (trigger.kind) {
    case 'daily': {
      const today = atTime(after, trigger.at);
      if (!today) return null;
      if (today > after) return today;
      today.setDate(today.getDate() + 1);
      return atTime(today, trigger.at);
    }
    case 'weekly':
      for (let offset = 0; offset <= 7; offset++) {
        const day = new Date(after);
        day.setDate(day.getDate() + offset);
        const time = atTime(day, trigger.at);
        // getDay() is 0 on Sunday; the backend counts from Monday.
        const weekday = (day.getDay() + 6) % 7;
        if (time && time > after && trigger.days.includes(weekday)) return time;
      }
      return null;
    case 'every':
      return trigger.hours > 0 ? new Date(after.getTime() + trigger.hours * 3_600_000) : null;
    default:
      return null;
  }
}

/** "in 3 h", "tomorrow at 03:00", "Mon at 07:30", for a time to come. */
export function whenLabel(at: number, now = Date.now()): string {
  const date = new Date(at);
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 1) return 'now';
  if (minutes < 60) return `in ${minutes} min`;
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const today = new Date(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return `today at ${time}`;
  if (date.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${date.toLocaleDateString('en-GB', { weekday: 'short' })} at ${time}`;
}

/** How long a run took, or has been running. */
export function runDuration(run: Pick<Run, 'startedAt' | 'endedAt'>, now = Date.now()): string | null {
  if (!run.startedAt) return null;
  return formatDuration(((run.endedAt ?? now) - run.startedAt) / 1000);
}

/** The agent and model a run or automation uses, as words. */
export function agentLabel(spec: Pick<RunSpec, 'agent' | 'model'>): string {
  return spec.model ? `${AGENT_NAMES[spec.agent]} · ${spec.model}` : AGENT_NAMES[spec.agent];
}

/** The placeholders a prompt can use, for the dialog's hints. */
export const PLACEHOLDERS: {
  name: string;
  detail: string;
  task?: boolean;
  ci?: boolean;
  precheck?: boolean;
  forge?: boolean;
}[] = [
  { name: 'project.name', detail: 'The project' },
  { name: 'date', detail: 'Today, YYYY-MM-DD' },
  { name: 'vault', detail: 'The memory vault' },
  { name: 'precheck', detail: 'What the precheck found: the new issues, the outdated packages…', precheck: true },
  { name: 'task.key', detail: 'The task’s key', task: true },
  { name: 'task.title', detail: 'Its title', task: true },
  { name: 'task.description', detail: 'Its description', task: true },
  { name: 'task.pullRequest', detail: 'Its pull request or merge request', task: true },
  { name: 'ci.prompt', detail: 'The whole request: the failing checks, their logs, fix it and push', ci: true },
  { name: 'ci.pullRequest', detail: 'The failing pull request or merge request', ci: true },
  { name: 'ci.branch', detail: 'Its branch, where the run works', ci: true },
  { name: 'ci.checks', detail: 'The failing checks’ names', ci: true },
  { name: 'ci.log', detail: 'The failing steps’ last 150 lines', ci: true },
  { name: 'forge.pullRequest', detail: 'The task’s pull request or merge request', forge: true },
  { name: 'forge.commit', detail: 'Its merge commit', forge: true },
  { name: 'forge.tag', detail: 'The tag that holds it', forge: true },
  { name: 'forge.release', detail: 'The release that holds it', forge: true },
  { name: 'forge.environment', detail: 'The environment it was deployed to', forge: true },
];

/** A "When CI fails" automation's prompt, to start from. */
export const CI_FIX_PROMPT = '{{ci.prompt}}';

/** A new automation's action: Claude Code in the project's folder (the vault on Home), editing files. */
export function defaultSpec(home: boolean): RunSpec {
  return {
    agent: 'claude',
    account: null,
    model: null,
    effort: null,
    place: home ? 'vault' : 'project',
    access: 'edit',
    prompt: '',
    timeoutMinutes: 30,
    retries: 0,
    maxTurns: null,
    maxBudgetUsd: null,
    fallback: false,
  };
}

/** The prechecks the dialog offers; `project`: needs the project's folder and repository. */
export const PRECHECKS: { kind: Precheck['kind']; label: string; detail: string; project: boolean }[] = [
  { kind: 'none', label: 'Always run', detail: 'The agent starts every time.', project: false },
  {
    kind: 'newIssues',
    label: 'New GitHub issues',
    detail: 'Issues opened since the last run (gh issue list).',
    project: true,
  },
  {
    kind: 'outdatedDeps',
    label: 'Outdated dependencies',
    detail: 'Asks pnpm, npm, Cargo or uv, from the lockfiles in the project’s folder.',
    project: true,
  },
  {
    kind: 'ciFailures',
    label: 'New CI failures',
    detail: 'Workflow runs that failed since the last run (gh run list).',
    project: true,
  },
  {
    kind: 'newCommits',
    label: 'New commits',
    detail: 'Commits on any branch since the last run, after a fetch.',
    project: true,
  },
  {
    kind: 'activity',
    label: 'New commits or board changes',
    detail: 'Commits since the last run, or tasks made or changed on the board.',
    project: true,
  },
  {
    kind: 'command',
    label: 'A command of yours',
    detail: 'Runs in the project’s folder: exit 0 means work, 1 nothing to do; its last line says why.',
    project: false,
  },
];

/** The precheck of a kind, a command's text kept. */
export function precheckOf(kind: Precheck['kind'], command: string): Precheck {
  return kind === 'command' ? { kind, command } : { kind };
}

/** "Skips without new issues", for an automation's line; null when it always runs. */
export function describePrecheck(precheck: Precheck | undefined): string | null {
  switch (precheck?.kind ?? 'none') {
    case 'none':
      return null;
    case 'newIssues':
      return 'skips without new issues';
    case 'outdatedDeps':
      return 'skips when dependencies are up to date';
    case 'ciFailures':
      return 'skips without new CI failures';
    case 'newCommits':
      return 'skips without new commits';
    case 'activity':
      return 'skips when nothing moved';
    case 'command':
      return 'skips when your check says so';
  }
}

/** "Skipped: nothing to do (no new issue since Dec 12, 09:00)". */
export function skipReason(run: Pick<Run, 'result'>): string {
  return run.result ? `nothing to do (${run.result})` : 'nothing to do';
}

const PLACES: RunPlace[] = ['project', 'session', 'vault', 'home'];
const ACCESSES: RunAccess[] = ['readOnly', 'edit', 'full'];
const TRIGGER_KINDS: AutomationTrigger['kind'][] = [
  'daily',
  'weekly',
  'every',
  'taskEnters',
  'pullRequest',
  'taskCreated',
  'ciFailed',
  'manual',
  'pullMerged',
  'pullClosed',
  'tagged',
  'released',
  'pipeline',
  'deployed',
];

const kindOf = (value: unknown): unknown =>
  typeof value === 'object' && value !== null && 'kind' in value ? value.kind : null;

/** A trigger as a template file writes it (its fields trusted: the files are ours). */
function isTrigger(value: unknown): value is AutomationTrigger {
  return TRIGGER_KINDS.some((k) => k === kindOf(value));
}

function isPrecheck(value: unknown): value is Precheck {
  return PRECHECKS.some((p) => p.kind === kindOf(value));
}

/**
 * A template file of `src-tauri/resources/automation-templates` (automation_templates.rs `parse`, for the browser
 * demo): a front matter of `key: value` lines, JSON when it reads as JSON, then the prompt.
 */
export function parseTemplate(id: string, text: string): AutomationTemplate | null {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
  if (!match) return null;
  const fields: Record<string, unknown> = { id };
  for (const line of (match[1] ?? '').split('\n')) {
    const at = line.indexOf(':');
    if (at < 0) continue;
    const value = line.slice(at + 1).trim();
    let parsed: unknown = value;
    try {
      parsed = JSON.parse(value);
    } catch {
      // Text, as written.
    }
    fields[line.slice(0, at).trim()] = parsed;
  }
  const text_ = (key: string) => {
    const value = fields[key];
    return typeof value === 'string' ? value : null;
  };
  const number = (key: string) => {
    const value = fields[key];
    return typeof value === 'number' ? value : null;
  };
  const name = text_('name');
  const trigger = fields.trigger;
  if (!name || !isTrigger(trigger)) return null;
  const precheck = fields.precheck;
  return {
    id,
    name,
    summary: text_('summary') ?? '',
    trigger,
    precheck: isPrecheck(precheck) ? precheck : { kind: 'none' },
    place: PLACES.find((p) => p === text_('place')) ?? 'project',
    access: ACCESSES.find((a) => a === text_('access')) ?? 'edit',
    effort: text_('effort'),
    timeoutMinutes: number('timeoutMinutes'),
    retries: number('retries') ?? 0,
    prompt: (match[2] ?? '').trim(),
  };
}
