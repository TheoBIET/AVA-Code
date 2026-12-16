import { listen } from '@tauri-apps/api/event';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { type Inbox, type InboxKind, type Project, api } from './api';
import { useSettingValue } from './appearance';
import { peek } from './cache';
import {
  BADGE_KEY,
  COUNT_FYI_KEY,
  type InboxLevel,
  LEVELS_KEY,
  NOTIFY_KEY,
  arrivals,
  chatQuestions,
  countOf,
  levelsOf,
  mergeItems,
  notificationOf,
} from './inboxItems';
import { isForeground } from './interval';
import { native } from './native';
import { useSessionStates } from './sessionActivity';

export * from './inboxItems';

/**
 * The "needs you" inbox in the UI: the backend derives the items (`inbox.rs`) from the agents' events, the tasks and
 * the team's messages; the chats' permission prompts, which only the UI sees, join them here. One store for the whole
 * window, so Home's view, the rail's count, the Dock badge and the notifications read the same list.
 */

// ---- The store -------------------------------------------------------------------------------------------------------

let current: Inbox = { items: [], snoozed: [] };
let loaded = false;
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;
let timer: number | undefined;

function emit() {
  for (const listener of listeners) listener();
}

/** Takes the backend's answer (a read, or an action's result). */
export function setInbox(next: Inbox) {
  current = next;
  loaded = true;
  emit();
}

export function reloadInbox(): Promise<void> {
  return api.inbox().then(setInbox, () => {});
}

/** Reads again soon: events come in bursts (an agent's tools, a board move). */
function soon() {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void reloadInbox(), 400);
}

/** Reads once, then follows what changes items: the agents' events, the boards, the messages, the inbox itself. */
function follow(): () => void {
  void reloadInbox();
  // A snooze comes back on time even if nothing else happens.
  const tick = window.setInterval(soon, native ? 30_000 : 4000);
  if (!native) return () => window.clearInterval(tick);
  const offs = ['agent-event', 'project-changed', 'message-posted', 'inbox-changed', 'ci-changed'].map((name) =>
    listen(name, soon),
  );
  return () => {
    window.clearInterval(tick);
    for (const off of offs) void off.then((f) => f());
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  stop ??= follow();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && stop) {
      stop();
      stop = null;
    }
  };
}

const snapshot = () => current;
const loadedSnapshot = () => loaded;

/** The sessions' folders of a project, as last listed. */
const sessionsOf = (projectId: string) =>
  (peek<{ sessions: { path: string }[] }>(`sessions:${projectId}`)?.sessions ?? []).map((s) => s.path);

/** The inbox across the projects: the backend's items and the chats' questions, newest first. */
export function useInbox(projects: Project[]): Inbox & { loaded: boolean } {
  const inbox = useSyncExternalStore(subscribe, snapshot);
  const ready = useSyncExternalStore(subscribe, loadedSnapshot);
  const states = useSessionStates();
  return useMemo(() => {
    const known = new Set(projects.map((p) => p.id));
    const asking = chatQuestions(states, projects, sessionsOf);
    const dropped = new Set(inbox.snoozed.map((i) => i.id));
    return {
      items: mergeItems(
        inbox.items,
        asking.filter((i) => !dropped.has(i.id)),
      ).filter((i) => known.has(i.projectId)),
      snoozed: inbox.snoozed.filter((i) => known.has(i.projectId)),
      loaded: ready,
    };
  }, [inbox, ready, states, projects]);
}

/** How each kind shows (needs you, FYI, hidden) and whether the FYI count, from settings.json. */
export function useInboxLevels(): { levels: Record<InboxKind, InboxLevel>; countFyi: boolean } {
  const value = useSettingValue(LEVELS_KEY);
  const countFyi = useSettingValue(COUNT_FYI_KEY) === true;
  const levels = useMemo(() => levelsOf(value), [value]);
  return { levels, countFyi };
}

/** What the counts show (Home's Inbox, a project's, the Dock): what needs the user, of one project or all of them. */
export function useInboxCount(projects: Project[], projectId: string | null = null): number {
  const { items } = useInbox(projects);
  const { levels, countFyi } = useInboxLevels();
  return countOf(projectId ? items.filter((i) => i.projectId === projectId) : items, levels, countFyi);
}

/**
 * The inbox outside its view, mounted once in the app: the count on the Dock icon, and a macOS notification when an
 * item that needs the user arrives while AVA is not in front (settings.json: `inbox.notifications`, `inbox.dockBadge`,
 * `inbox.levels`, `inbox.countFyi`). What is there at
 * launch is known already: only what comes after is announced.
 */
export function useInboxAlerts(projects: Project[]) {
  const { items, loaded } = useInbox(projects);
  const { levels, countFyi } = useInboxLevels();
  const notify = useSettingValue(NOTIFY_KEY) !== false;
  const badge = useSettingValue(BADGE_KEY) !== false;
  const known = useRef<Set<string> | null>(null);
  const count = badge ? countOf(items, levels, countFyi) : 0;
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const fresh = known.current ? arrivals(known.current, items) : [];
    known.current = new Set([...(known.current ?? []), ...items.map((i) => i.id)]);
    // Only what needs the user is announced: FYI and hidden kinds arrive quietly.
    const loud = fresh.filter((i) => levels[i.kind] === 'shown');
    const note = notify && !isForeground() ? notificationOf(loud, projects) : null;
    if (count === lastCount.current && !note) return;
    lastCount.current = count;
    void api.inboxAlert(count, note?.title ?? null, note?.body ?? null).catch(() => {});
  }, [items, loaded, notify, count, projects, levels]);
}
