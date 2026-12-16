import { listen } from '@tauri-apps/api/event';
import { useMemo, useSyncExternalStore } from 'react';

import { END_EVENTS, RECENT_EVENT, WAIT_EVENTS } from './agentDoing';
import { AGENT_NAMES, type AgentEvent, type Project, api } from './api';
import { peek } from './cache';
import { useLimitStops } from './limitResume';
import { type LimitHit, limitHits, limitLabel, resumesLabel, withStops } from './limitState';
import { native } from './native';
import { type SessionState, useSessionStates } from './sessionActivity';

/**
 * What the agents of a session or a project are up to, as one badge says it: the most important state only. An agent
 * asking a question (a permission prompt, a question in a chat) comes first, then one that needs you otherwise
 * (finished with news unseen, blocked), then how many work. Read from what AVA already follows: the terminals' and
 * chats' states (`sessionActivity`) and the agents' events (their hooks and the board).
 */
export type Activity = {
  kind: 'asking' | 'attention' | 'working';
  count: number;
  label: string;
  /** The attention is a usage limit (`lib/limits.ts`). */
  limit?: boolean;
  /** The limited agent goes on by itself: "Resumes at 15:00". */
  resumes?: string | undefined;
};

/** How many events are kept: enough for the newest of each folder. */
const KEPT = 300;

let events: AgentEvent[] = [];
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function emit() {
  for (const listener of listeners) listener();
}

/** Reads the events once, then follows them: live in the app, every 4 s in the browser demo. */
function follow(): () => void {
  const load = () =>
    api.agentEvents(null, null, KEPT).then(
      (list) => {
        events = [...list].sort((a, b) => b.at - a.at);
        emit();
      },
      () => {},
    );
  void load();
  if (native) {
    const unlisten = listen<AgentEvent>('agent-event', (e) => {
      events = [e.payload, ...events].slice(0, KEPT);
      emit();
    });
    return () => void unlisten.then((f) => f());
  }
  const timer = window.setInterval(() => void load(), 4000);
  return () => window.clearInterval(timer);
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

/** The agents' events, newest first, followed while something shows them. */
function useAgentEventFeed(): AgentEvent[] {
  return useSyncExternalStore(subscribe, () => events);
}

/** Claude Code's reminder after a minute idle: it waits, but asks nothing. */
const IDLE_REMINDER = /waiting for your input/i;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

/** One folder's state: what its terminal or chat says, and its newest recent event. */
type Folder = { state: SessionState | undefined; event: AgentEvent | null; limit?: LimitHit | undefined };

function folderActivity({ state, event, limit }: Folder): {
  asking: string | null;
  attention: string | null;
  working: boolean;
  limit: boolean;
  resumes: string | undefined;
} {
  const who = event?.runtime ? AGENT_NAMES[event.runtime] : null;
  const chatWho = state?.asking ? AGENT_NAMES[state.asking] : null;
  let asking: string | null = null;
  if (state?.asking) asking = `${chatWho} asks a question`;
  else if (event?.kind === 'waiting' && !IDLE_REMINDER.test(event.detail ?? '') && !state?.working)
    asking = event.detail?.trim() || `${who ?? 'An agent'} asks a question`;
  // A call for attention the user has seen since (they opened the session) is read; a question stays until answered.
  const unseen = event !== null && event.at > (state?.seenAt ?? 0);
  // A usage limit stops the agent until it is prompted again (or another takes over).
  const limited = limit !== undefined && !state?.working;
  let attention: string | null = null;
  if (limited) attention = limitLabel(limit);
  else if (state?.news) attention = 'Something new from the agent';
  else if (event?.kind === 'blocked' && unseen) attention = `${who ?? 'An agent'} is blocked`;
  else if (event?.kind === 'waiting' && !asking && unseen) attention = `${who ?? 'An agent'} waits for you`;
  const busy = event !== null && !END_EVENTS.includes(event.kind) && !WAIT_EVENTS.includes(event.kind);
  return {
    asking,
    attention,
    working: !limited && (Boolean(state?.working) || (busy && !state?.news)),
    limit: limited && !asking,
    resumes: limited && limit.resumesAt !== null ? resumesLabel(limit.resumesAt) : undefined,
  };
}

/** The badge for a set of folders: the most important state among them. */
function summarize(folders: Folder[]): Activity | null {
  const each = folders.map(folderActivity);
  const asking = each.flatMap((f) => (f.asking ? [f.asking] : []));
  if (asking.length > 0)
    return {
      kind: 'asking',
      count: asking.length,
      label: asking.length === 1 && asking[0] ? asking[0] : `${asking.length} agents ask a question`,
    };
  const attention = each.flatMap((f) => (f.attention ? [f.attention] : []));
  if (attention.length > 0)
    return {
      kind: 'attention',
      count: attention.length,
      label: attention.length === 1 && attention[0] ? attention[0] : `${attention.length} agents need you`,
      limit: each.some((f) => f.limit),
      resumes: each.find((f) => f.resumes)?.resumes,
    };
  const working = each.filter((f) => f.working).length;
  if (working > 0)
    return { kind: 'working', count: working, label: `${plural(working, 'An agent', 'agents')} working` };
  return null;
}

const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

export type ActivityReader = {
  /** A session's folder, or the project's own (`except` its sessions' folders, when they sit inside it). */
  folder: (path: string | null, except?: string[]) => Activity | null;
  /** A project: its folder, its sessions' (as last listed), and wherever its agents reported from. */
  project: (project: Project) => Activity | null;
  /** Several projects together: a folder of the rail. */
  projects: (projects: Project[]) => Activity | null;
};

/** Reads the activity of folders and projects, following the terminals, the chats and the agents' events. */
export function useActivity(): ActivityReader {
  const states = useSessionStates();
  const feed = useAgentEventFeed();
  const stops = useLimitStops();
  return useMemo(() => {
    const now = Date.now();
    const limits = withStops(limitHits(feed, now), stops);
    const recent = feed.filter((e) => e.cwd !== null && now - e.at < RECENT_EVENT);
    /** The newest recent event in a folder, not one of its `except` folders. */
    const newestIn = (path: string, except: string[] = []) =>
      recent.find((e) => e.cwd !== null && inside(e.cwd, path) && !except.some((x) => inside(e.cwd ?? '', x))) ?? null;
    const at = (path: string, except: string[] = []): Folder => ({
      state: states.get(path),
      event: newestIn(path, except),
      limit: limits.get(path),
    });

    const foldersOf = (project: Project): Folder[] => {
      const sessions = (
        peek<{ sessions: { path: string; missing?: boolean }[] }>(`sessions:${project.id}`)?.sessions ?? []
      )
        .map((s) => s.path)
        .filter((p) => p !== project.path);
      const known = [...(project.path ? [project.path] : []), ...sessions];
      const folders = known.map((path) =>
        at(path, path === project.path ? sessions.filter((s) => inside(s, path)) : []),
      );
      // Agents that reported from a folder not listed (sessions not read yet): each such folder once.
      const elsewhere = new Set<string>();
      for (const e of recent) {
        if (e.projectId === project.id && e.cwd && !known.some((k) => inside(e.cwd ?? '', k))) elsewhere.add(e.cwd);
      }
      return [...folders, ...[...elsewhere].map((path) => at(path))];
    };

    return {
      folder: (path, except = []) => (path ? summarize([at(path, except)]) : null),
      project: (project) => summarize(foldersOf(project)),
      projects: (projects) => summarize(projects.flatMap(foldersOf)),
    };
  }, [states, feed, stops]);
}

/** The folders whose agent is stopped by a usage limit, followed with the agents' events. */
export function useLimitHits(): Map<string, LimitHit> {
  const feed = useAgentEventFeed();
  const stops = useLimitStops();
  return useMemo(() => withStops(limitHits(feed), stops), [feed, stops]);
}
