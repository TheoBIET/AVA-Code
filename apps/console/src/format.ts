import type { TaskStatus } from '@ava/ui';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
const usdWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('en-US');

/** `$1,234.56`. */
export const formatCost = (value: number) => usd.format(value);
/** `$1,235`, for axes. */
export const formatCostShort = (value: number) => usdWhole.format(value);
/** `12.3M`, `340K`. */
export const formatTokens = (value: number) => compact.format(value);
export const formatWhole = (value: number) => whole.format(value);

/** A `YYYY-MM-DD` day as a date at noon, local time, so no time zone moves it to another day. */
export const asDate = (day: string) => new Date(`${day}T12:00:00`);

const shortDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const longDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const weekdayDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const dateTime = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const fullDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

export const formatShortDay = (day: string) => shortDay.format(asDate(day));
export const formatLongDay = (day: string) => longDay.format(asDate(day));
export const formatDateTime = (ms: number) => dateTime.format(new Date(ms));
export const formatDate = (ms: number) => fullDate.format(new Date(ms));

/** `YYYY-MM-DD` of a time, in local time. */
export function dayOf(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The `count` days ending today, oldest first. */
export function lastDays(count: number, end = new Date()): string[] {
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(end);
    date.setDate(date.getDate() - (count - 1 - i));
    return dayOf(date);
  });
}

/** Every day from `from` to `to`, both included. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  const date = asDate(from);
  const end = asDate(to);
  while (date <= end && days.length < 800) {
    days.push(dayOf(date));
    date.setDate(date.getDate() + 1);
  }
  return days;
}

/** "just now", "4 min ago", "3 h ago", "5 d ago", then the date. */
export function formatAgo(ms: number, now = Date.now()): string {
  const seconds = Math.max(0, (now - ms) / 1000);
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  if (seconds < 30 * 86400) return `${Math.floor(seconds / 86400)} d ago`;
  return formatDate(ms);
}

/** How long since: "12 min", "3 h 20". */
export function formatSince(ms: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - ms) / 60000));
  if (minutes < 1) return 'just started';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${String(minutes % 60).padStart(2, '0')}`;
  return `${Math.floor(hours / 24)} d`;
}

/** The day a time falls on, as a heading: Today, Yesterday, then "Mon, Dec 8". */
export function dayHeading(ms: number, now = new Date()): string {
  const day = dayOf(new Date(ms));
  if (day === dayOf(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === dayOf(yesterday)) return 'Yesterday';
  return weekdayDay.format(new Date(ms));
}

/** The board's columns, in order (as AVA's `lib/tasks.ts`). */
export const STATUSES: { id: TaskStatus; label: string }[] = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'draft', label: 'Draft' },
  { id: 'todo', label: 'Todo' },
  { id: 'inProgress', label: 'In progress' },
  { id: 'inTesting', label: 'In testing' },
  { id: 'inReview', label: 'In review' },
  { id: 'waitingForMerge', label: 'Waiting for merge' },
  { id: 'done', label: 'Done' },
];

export function statusLabel(status: string | null | undefined): string {
  return STATUSES.find((s) => s.id === status)?.label ?? status ?? 'Backlog';
}

export function isStatus(value: string | null | undefined): value is TaskStatus {
  return STATUSES.some((s) => s.id === value);
}

/** Each status's fill in the stacked bars: the same hues as `StatusIcon`. */
export const STATUS_FILL: Record<TaskStatus, string> = {
  backlog: 'var(--color-border-strong)',
  draft: 'color-mix(in oklab, var(--color-faint) 45%, transparent)',
  todo: 'var(--color-faint)',
  inProgress: 'var(--color-warning)',
  inTesting: 'color-mix(in oklab, var(--color-warning) 65%, var(--color-success))',
  inReview: 'color-mix(in oklab, var(--color-accent) 70%, transparent)',
  waitingForMerge: 'var(--color-success)',
  done: 'var(--color-accent)',
};
