import { AGENT_NAMES } from '@ava/ui/types.ts';

import type { InboxItem, InboxKind, Project, TaskStatus } from './api';
import { askSummary } from './asks';
import { type LimitHit, resetsOf } from './limitState';
import { pullNoun } from './pulls';
import type { SessionState } from './sessionActivity';
import { categoryOf, doneColumn, nextColumn, reviewColumn } from './tasks';

/*
 * The inbox's pure logic, apart from its store (`inbox.ts`) so the tests run it without Tauri: grouping, snooze times,
 * what a notification says, what Decide does to a task, and the chats' questions as items.
 */

/** The kinds in the order the inbox groups them: what blocks an agent first, then the rest, then what is only news. */
export const KINDS: InboxKind[] = [
  'ask',
  'question',
  'blocker',
  'delegation',
  'review',
  'mention',
  'limitHit',
  'ciFailed',
  'ciInfra',
  'stopped',
];

export const KIND_LABELS: Record<InboxKind, string> = {
  question: 'Questions',
  blocker: 'Blockers',
  stopped: 'Stopped',
  review: 'Ready for review',
  mention: 'Mentions',
  ciFailed: 'CI failed',
  ciInfra: 'CI couldn’t run',
  delegation: 'Delegations',
  limitHit: 'Usage limits',
  ask: 'Asks',
};

/**
 * How a kind shows (settings.json `inbox.levels`, per kind): `shown` needs the user (on top, in the counts), `quiet` is
 * for their information (FYI: below, folded, counted only if `inbox.countFyi`), `hidden` is never shown.
 */
export type InboxLevel = 'shown' | 'quiet' | 'hidden';
export const LEVELS_KEY = 'inbox.levels';
export const COUNT_FYI_KEY = 'inbox.countFyi';

/**
 * Out of the box: what only the user can settle (questions, asks and design reviews, blockers, reviews, mentions, a
 * delegation at its cap) needs them; what tells them something happened (CI red, CI that could not run, an agent
 * stopped or out of its limit) is FYI.
 */
export const DEFAULT_LEVELS: Record<InboxKind, InboxLevel> = {
  ask: 'shown',
  question: 'shown',
  blocker: 'shown',
  delegation: 'shown',
  review: 'shown',
  mention: 'shown',
  limitHit: 'quiet',
  ciFailed: 'quiet',
  ciInfra: 'quiet',
  stopped: 'quiet',
};

export const LEVEL_LABELS: Record<InboxLevel, string> = { shown: 'Needs you', quiet: 'FYI', hidden: 'Hidden' };

/** The levels as settings.json holds them (`{ "ciFailed": "shown" }`, the rest by default). */
export function levelsOf(value: unknown): Record<InboxKind, InboxLevel> {
  const levels = { ...DEFAULT_LEVELS };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const own = new Map<string, unknown>(Object.entries(value));
    for (const kind of KINDS) {
      const level = own.get(kind);
      if (level === 'shown' || level === 'quiet' || level === 'hidden') levels[kind] = level;
    }
  }
  return levels;
}

/** The overrides to save once `kind` is set to `level`: only what differs from the defaults, `null` for none. */
export function withLevel(
  value: unknown,
  kind: InboxKind,
  level: InboxLevel,
): Partial<Record<InboxKind, InboxLevel>> | null {
  const levels = { ...levelsOf(value), [kind]: level };
  const own = Object.fromEntries(KINDS.filter((k) => levels[k] !== DEFAULT_LEVELS[k]).map((k) => [k, levels[k]]));
  return Object.keys(own).length ? own : null;
}

/** The items in their two tiers: what needs the user, and what is for their information; hidden kinds left out. */
export function tiersOf<T extends Pick<InboxItem, 'kind'>>(
  items: T[],
  levels: Record<InboxKind, InboxLevel>,
): { needs: T[]; fyi: T[] } {
  return {
    needs: items.filter((i) => levels[i.kind] === 'shown'),
    fyi: items.filter((i) => levels[i.kind] === 'quiet'),
  };
}

/** What the counts say (the Dock, Home, a project's Inbox): what needs the user, and the FYI too when chosen. */
export function countOf(
  items: Pick<InboxItem, 'kind'>[],
  levels: Record<InboxKind, InboxLevel>,
  countFyi: boolean,
): number {
  return items.filter((i) => levels[i.kind] === 'shown' || (countFyi && levels[i.kind] === 'quiet')).length;
}

/** Each kind there is, in `KINDS` order, with how many: the filter's chips. */
export function kindCounts(items: Pick<InboxItem, 'kind'>[]): { kind: InboxKind; count: number }[] {
  return KINDS.map((kind) => ({ kind, count: items.filter((i) => i.kind === kind).length })).filter((k) => k.count > 0);
}

/** The items of the kinds chosen; all of them when none is. */
export function filterKinds<T extends Pick<InboxItem, 'kind'>>(items: T[], kinds: readonly InboxKind[]): T[] {
  return kinds.length ? items.filter((i) => kinds.includes(i.kind)) : items;
}

/** Where a view's filter is remembered (localStorage): Home's, or a project's. */
export const filterKey = (projectId: string | null) => `ava.inbox.filter.${projectId ?? 'home'}`;

/** A remembered filter, the kinds that still exist. */
export function parseFilter(text: string | null): InboxKind[] {
  try {
    const value: unknown = JSON.parse(text ?? '[]');
    return Array.isArray(value) ? KINDS.filter((k) => value.includes(k)) : [];
  } catch {
    return [];
  }
}

export type Grouping = 'project' | 'kind';
export const GROUPING_KEY = 'ava.inbox.group';

/** settings.json: macOS notifications for new items while AVA is not in front, and the count on the Dock icon. */
export const NOTIFY_KEY = 'inbox.notifications';
export const BADGE_KEY = 'inbox.dockBadge';

/** A group of items; `kind` set when grouped by kind. */
export type Group = { key: string; label: string; kind: InboxKind | null; items: InboxItem[] };

/**
 * The items in groups: by project (the project with the newest item first) or by kind (`KINDS` order). Items keep
 * their order inside a group: newest first.
 */
export function groupItems(items: InboxItem[], by: Grouping, projects: Pick<Project, 'id' | 'name'>[]): Group[] {
  const groups = new Map<string, Group>();
  for (const item of items) {
    const key = by === 'project' ? item.projectId : item.kind;
    let group = groups.get(key);
    if (!group) {
      const label =
        by === 'project'
          ? (projects.find((p) => p.id === item.projectId)?.name ?? 'A project')
          : KIND_LABELS[item.kind];
      group = { key, label, kind: by === 'kind' ? item.kind : null, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  const list = [...groups.values()];
  if (by === 'kind') list.sort((a, b) => KINDS.indexOf(a.kind ?? 'question') - KINDS.indexOf(b.kind ?? 'question'));
  return list;
}

/** Newest first, the same item once (a chat's question may also come from its agent's events). */
export function mergeItems(...lists: InboxItem[][]): InboxItem[] {
  const seen = new Set<string>();
  return lists
    .flat()
    .filter((i) => !seen.has(i.id) && Boolean(seen.add(i.id)))
    .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

export type SnoozeChoice = 'laterToday' | 'tomorrow' | 'nextWeek';

/** The morning hour snoozes come back at. */
const MORNING = 9;
/** "Later today" is this far ahead, unless the evening is too close: then tomorrow morning. */
const LATER = 3;
const EVENING = 20;

/**
 * When a snooze ends, in milliseconds: three hours from now (tomorrow morning past 8 pm), tomorrow at 9, or Monday at
 * 9 (the Monday after next on a Monday).
 */
export function snoozeUntil(choice: SnoozeChoice, now: Date = new Date()): number {
  const at = new Date(now);
  if (choice === 'laterToday') {
    at.setHours(at.getHours() + LATER);
    if (at.getDate() === now.getDate() && at.getHours() < EVENING) return at.getTime();
    return snoozeUntil('tomorrow', now);
  }
  const days = choice === 'tomorrow' ? 1 : (8 - now.getDay()) % 7 || 7;
  at.setDate(at.getDate() + days);
  at.setHours(MORNING, 0, 0, 0);
  return at.getTime();
}

/** "today at 14:30", "tomorrow at 09:00", "Mon 15 Dec at 09:00": when a snoozed item comes back. */
export function backLabel(until: number, now: Date = new Date()): string {
  const at = new Date(until);
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  const date = at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${date} at ${time}`;
}

/** The items that were not there before: what a notification announces. */
export function arrivals(known: ReadonlySet<string>, items: InboxItem[]): InboxItem[] {
  return items.filter((i) => !known.has(i.id));
}

/** The next row for j/k or the arrows: clamped to the list. */
export function stepTo(at: number, step: number, length: number): number {
  if (length === 0) return -1;
  if (at < 0) return step > 0 ? 0 : length - 1;
  return Math.min(length - 1, Math.max(0, at + step));
}

/** Who an item comes from, in words. */
export function whoName(item: InboxItem): string {
  return item.who?.name ?? 'An agent';
}

/** What an item needs, in one line: an ask says it itself (the backend's line names no review sections). */
export function summaryOf(item: InboxItem): string {
  return item.kind === 'ask' && item.ask ? askSummary(item.ask) : item.summary;
}

/**
 * An item's line under its title in the inbox. An ask names itself (its title) before what it asks, so two asks on one
 * task read apart; a review titled as by default ("Review <sections>") says its sections once.
 */
export function rowSummary(item: InboxItem): string {
  const ask = item.kind === 'ask' ? item.ask : null;
  if (!ask) return summaryOf(item);
  const summary = askSummary(ask);
  const title = ask.title.trim();
  const plain = ask.body.kind === 'review' && title === `Review ${(ask.body.sectionNames ?? []).join(' · ')}`;
  return title && !plain ? `${title} · ${summary}` : summary;
}

/** The row to go on with once `id` leaves the list (sent, skipped): the one after it, else the one before. */
export function itemAfter(items: Pick<InboxItem, 'id'>[], id: string): string | null {
  const at = items.findIndex((i) => i.id === id);
  if (at === -1) return items[0]?.id ?? null;
  return items[at + 1]?.id ?? items[at - 1]?.id ?? null;
}

/**
 * What dismissing an item does: an ask is skipped (an agent waits on it, the backend refuses to drop it), a chat's
 * question waits for its answer, the rest leave the inbox.
 */
export function dismissAction(item: InboxItem): 'skip' | 'dismiss' | 'none' {
  if (item.kind === 'ask') return 'skip';
  if (item.id.startsWith('chat:')) return 'none';
  return 'dismiss';
}

/** The ask an `ask` item is about: its own, or the one its id names when the item came without it. */
export function askIdOf(item: InboxItem): string {
  return item.ask?.id ?? item.id.replace(/^ask:/, '');
}

/** The item as a line that stands alone: a notification's title. */
export function headline(item: InboxItem): string {
  const who = whoName(item);
  switch (item.kind) {
    case 'question':
      return `${who} needs you`;
    case 'blocker':
      return `${who} is blocked`;
    case 'stopped':
      return `${who} stopped before finishing`;
    case 'review':
      return item.taskKey ? `${item.taskKey} is ready for review` : 'Ready for review';
    case 'mention':
      return item.messageId ? `${who} wrote to you` : `${who} mentioned you`;
    case 'ciFailed':
      return item.taskKey
        ? `CI failed on ${item.taskKey}`
        : `CI failed on a ${item.url ? pullNoun(item.url) : 'pull request'}`;
    case 'ciInfra':
      return item.taskTitle ?? 'CI could not run';
    case 'delegation':
      return `${who} waits for you`;
    case 'limitHit':
      return `${who} hit its usage limit`;
    case 'ask':
      return `${who} asks: ${item.ask?.title ?? item.summary}`;
  }
}

/** A notification for what just arrived: one item says itself, several are counted. */
export function notificationOf(
  fresh: InboxItem[],
  projects: Pick<Project, 'id' | 'name'>[],
): { title: string; body: string } | null {
  const [first] = fresh;
  if (!first) return null;
  if (fresh.length === 1) {
    const project = projects.find((p) => p.id === first.projectId)?.name;
    const task = first.taskKey ?? first.taskTitle;
    return { title: headline(first), body: [summaryOf(first), [project, task].filter(Boolean).join(' · ')].join('\n') };
  }
  return { title: `${fresh.length} things need you`, body: fresh.map(headline).join('\n') };
}

/**
 * Decide, per kind: the natural thing. A question or a stop opens the agent's session; a review moves the task on
 * (`nextStatus`); a blocker is resolved (its bot is told); a mention is done; failing checks go back to the agent.
 */
export const DECIDE: Record<InboxKind, { label: string; detail: string }> = {
  question: { label: 'Answer', detail: 'Open the session to answer' },
  stopped: { label: 'Resume', detail: 'Open the session to start the agent again' },
  review: { label: 'Accept', detail: 'Move the task forward' },
  blocker: { label: 'Resolved', detail: 'Tell the bot it can go on' },
  mention: { label: 'Done', detail: 'Mark it handled' },
  ciFailed: { label: 'Fix it', detail: 'Send the failing log to the agent: its terminal, else a headless run' },
  ciInfra: { label: 'Seen', detail: 'Not the code’s fault: nothing for an agent to fix. It leaves the inbox' },
  delegation: { label: 'Go on', detail: 'Let the delegation go on past its cap, or accept its work as it is' },
  limitHit: { label: 'Continue', detail: 'Hand the work over to another account or agent, in the same folder' },
  ask: { label: 'Answer', detail: 'Answer the agent’s questions' },
};

/** What Decide does for an item: an ask that is a review opens the review, the others follow their kind. */
export function decisionOf(item: InboxItem): { label: string; detail: string } {
  if (item.kind === 'ask' && item.ask?.body.kind === 'review') {
    return { label: 'Open review', detail: 'Review the sections in the Design view' };
  }
  return DECIDE[item.kind];
}

/** A usage-limit item as the handover reads it (`lib/limits.ts`). */
export function limitHitOf(item: InboxItem): LimitHit | null {
  if (item.kind !== 'limitHit' || !item.folder) return null;
  return {
    folder: item.folder,
    projectId: item.projectId,
    agent: item.who?.runtime ?? 'claude',
    account: item.account ?? null,
    message: item.summary,
    resets: resetsOf(item.summary),
    at: item.at,
    taskId: item.taskId,
    resumable: false,
    resumesAt: null,
  };
}

/**
 * Where a task goes once its review is accepted: from a review column, the next column (with a pull request: in review
 * → waiting for merge) or done; work started with a pull request opened → the review column.
 */
export function nextStatus(
  project: Pick<Project, 'workflow'> | null | undefined,
  status: TaskStatus,
  pullRequest: boolean,
): TaskStatus | null {
  const category = categoryOf(project, status);
  if (category === 'review') return (pullRequest ? nextColumn(project, status) : null) ?? doneColumn(project);
  if (category === 'started') return reviewColumn(project);
  return null;
}

const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
const baseName = (path: string) => path.split('/').filter(Boolean).pop() ?? '';

/** The project a workspace belongs to: its folder, a listed session's, or `~/ava/sessions/<its folder>/…`. */
export function projectOfFolder(
  folder: string,
  projects: Pick<Project, 'id' | 'path'>[],
  sessions: (projectId: string) => string[] = () => [],
): string | null {
  for (const project of projects) {
    if (sessions(project.id).some((s) => inside(folder, s))) return project.id;
  }
  for (const project of projects) {
    if (project.path && inside(folder, project.path)) return project.id;
  }
  for (const project of projects) {
    if (project.path && folder.includes(`/ava/sessions/${baseName(project.path)}/`)) return project.id;
  }
  return null;
}

/** First seen, per chat: a question keeps its age while it waits. */
const chatSince = new Map<string, number>();

/** The chats whose agent asks something (a permission), as items: only the UI sees them. */
export function chatQuestions(
  states: ReadonlyMap<string, SessionState>,
  projects: Pick<Project, 'id' | 'path'>[],
  sessions: (projectId: string) => string[] = () => [],
  now = Date.now(),
): InboxItem[] {
  const out: InboxItem[] = [];
  for (const [folder, state] of states) {
    if (!state.asking) {
      chatSince.delete(folder);
      continue;
    }
    const projectId = projectOfFolder(folder, projects, sessions);
    if (!projectId) continue;
    const at = chatSince.get(folder) ?? now;
    chatSince.set(folder, at);
    const name = AGENT_NAMES[state.asking];
    out.push({
      id: `chat:${folder}`,
      kind: 'question',
      projectId,
      at,
      taskId: null,
      taskKey: null,
      taskTitle: null,
      who: { name, memberId: null, botId: null, runtime: state.asking },
      summary: `${name} asks for your permission in its chat`,
      folder,
      url: null,
      messageId: null,
      snoozedUntil: null,
    });
  }
  return out;
}
