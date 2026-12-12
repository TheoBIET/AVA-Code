import { AGENT_NAMES } from '@ava/ui/types.ts';

import type { AutomationTrigger, Run, RunSpec, RunStatus } from './api';
import { formatDuration } from './format';
import { STATUSES } from './tasks';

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
};

/** Its colour (a token), always shown with its word. */
export const RUN_STATUS_TONES: Record<RunStatus, string> = {
  queued: 'text-muted',
  running: 'text-accent-text',
  done: 'text-success',
  failed: 'text-danger',
  timedOut: 'text-warning',
  cancelled: 'text-faint',
};

export const finished = (status: RunStatus) => status !== 'queued' && status !== 'running';

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "Every day at 03:00", "Weekdays at 07:30", "When a task enters In review". */
export function describeTrigger(trigger: AutomationTrigger): string {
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
      return `When a task enters ${STATUSES.find((s) => s.id === trigger.status)?.label ?? trigger.status}`;
    case 'pullRequest':
      return 'When a task gets a pull request';
    case 'taskCreated':
      return trigger.tag ? `When a task tagged “${trigger.tag}” is created` : 'When a task is created';
    case 'ciFailed':
      return 'When CI fails on a task’s pull request';
    case 'manual':
      return 'When started by hand';
  }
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
export const PLACEHOLDERS: { name: string; detail: string; task?: boolean; ci?: boolean }[] = [
  { name: 'project.name', detail: 'The project' },
  { name: 'date', detail: 'Today, YYYY-MM-DD' },
  { name: 'vault', detail: 'The memory vault' },
  { name: 'task.key', detail: 'The task’s key', task: true },
  { name: 'task.title', detail: 'Its title', task: true },
  { name: 'task.description', detail: 'Its description', task: true },
  { name: 'task.pullRequest', detail: 'Its pull request', task: true },
  { name: 'ci.prompt', detail: 'The whole request: the failing checks, their logs, fix it and push', ci: true },
  { name: 'ci.pullRequest', detail: 'The failing pull request', ci: true },
  { name: 'ci.branch', detail: 'Its branch, where the run works', ci: true },
  { name: 'ci.checks', detail: 'The failing checks’ names', ci: true },
  { name: 'ci.log', detail: 'The failing steps’ last 150 lines', ci: true },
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
