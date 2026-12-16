import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';

import { type Project, type SharedClaim, type SharedState, api } from './api';
import { foregroundInterval } from './interval';
import { onSharedEvent } from './native';

/** What the backend last said of a shared project, and who on screen reads it. */
type Entry = {
  state: SharedState | null;
  /** The JSON of `state`, so a poll that finds nothing new re-renders nothing. */
  json: string;
  listeners: Set<() => void>;
  /** Stops the poll and the events; set while anyone listens. */
  stop: (() => void) | null;
  /** The last request sent: an older answer arriving late is dropped. */
  asked: number;
};

/** One entry per shared project, whatever the number of views that show it: one poll each. */
const entries = new Map<string, Entry>();

function entryOf(projectId: string): Entry {
  let entry = entries.get(projectId);
  if (!entry) {
    entry = { state: null, json: 'null', listeners: new Set(), stop: null, asked: 0 };
    entries.set(projectId, entry);
  }
  return entry;
}

/** Asks the backend for a shared project's state now, for everyone who shows it. */
export function refreshShared(projectId: string) {
  const entry = entryOf(projectId);
  entry.asked += 1;
  const asked = entry.asked;
  void api.sharedState(projectId).then(
    (next) => {
      if (asked !== entry.asked) return;
      const json = JSON.stringify(next);
      if (json === entry.json) return;
      entry.state = next;
      entry.json = json;
      for (const listener of entry.listeners) listener();
    },
    () => {},
  );
}

function subscribe(projectId: string, listener: () => void): () => void {
  const entry = entryOf(projectId);
  entry.listeners.add(listener);
  if (!entry.stop) {
    refreshShared(projectId);
    const stopEvents = onSharedEvent((event) => {
      if (event.projectId === projectId && event.kind === 'changed') refreshShared(projectId);
    });
    // The connection's own state (connecting, reconnecting) changes without an event at first.
    const stopTimer = foregroundInterval(() => refreshShared(projectId), 5000);
    entry.stop = () => {
      stopEvents();
      stopTimer();
    };
  }
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size > 0) return;
    entry.stop?.();
    entry.stop = null;
  };
}

const noop = () => () => {};

/**
 * A shared project's live state (online, role, members, requests, claims), kept current by the backend's events; null
 * for a project that is not shared, or until the backend answers. Every view of a project shares one poll.
 */
export function useShared(project: Project): SharedState | null {
  const id = project.shared ? project.id : null;
  const listen = useCallback((listener: () => void) => (id ? subscribe(id, listener) : noop()), [id]);
  return useSyncExternalStore(listen, () => (id ? (entries.get(id)?.state ?? null) : null));
}

/** A shared board takes no change offline (or still connecting), nor from a viewer. */
export function readOnlyOf(project: Project, state: SharedState | null): boolean {
  return Boolean(project.shared) && (!state?.online || state.role === 'viewer');
}

/** Still connecting, as opposed to offline: no snapshot since AVA started, and no failure yet. */
export function connecting(state: SharedState | null): boolean {
  return !state || (!state.synced && !state.error);
}

const AGENTS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  kilo: 'Kilo',
  opencode: 'OpenCode',
};

/** `claude` → Claude; an unknown agent keeps its name. */
export function agentName(kind: string): string {
  return AGENTS[kind] ?? (kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : 'An agent');
}

/** "Claude · marc on feat/login", or "marc" for a person's claim. */
export function claimLabel(claim: SharedClaim): string {
  const who = claim.agent ? `${agentName(claim.agent)} · ${claim.login}` : claim.login;
  return claim.session ? `${who} on ${claim.session}` : who;
}

/**
 * A GitHub account's picture; none in the browser preview, whose logins are made up (the README's and the site's
 * media come from it, and must not show strangers' faces).
 */
export function avatarOf(login: string, size = 40): string | null {
  if (!('__TAURI_INTERNALS__' in window)) return null;
  return `https://github.com/${encodeURIComponent(login)}.png?size=${size}`;
}

/** The board on screen: its shared state, and whether it takes changes. */
export type SharedBoard = { state: SharedState | null; readOnly: boolean };

export const SharedContext = createContext<SharedBoard>({ state: null, readOnly: false });

/** Who holds a task of the board on screen, if anyone. */
export function useClaim(taskId: string): SharedClaim | null {
  return useContext(SharedContext).state?.claims.find((c) => c.taskId === taskId) ?? null;
}

/** The shared state of the board on screen. */
export function useSharedContext(): SharedState | null {
  return useContext(SharedContext).state;
}

/** Whether the board on screen takes no change: a shared board offline, or the user a viewer. */
export function useReadOnly(): boolean {
  return useContext(SharedContext).readOnly;
}
