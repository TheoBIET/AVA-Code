import { useEffect, useSyncExternalStore } from 'react';

import { type AgentKind, type LimitFallback, api } from './api';
import type { LimitHit } from './limitState';

export { LIMIT_EVENT, type LimitHit, fallbackHint, limitHits, limitLabel, resetsOf, resumesLabel } from './limitState';

/*
 * Usage limits hit by the agents (limits.rs): a `limited` event in a folder, until an agent is prompted or started
 * there again. "Continue on…" lists the other accounts and agents and hands the work over: a new agent tab in the same
 * folder, on the chosen account, told the task and what was done. The project's view opens the tab (its terminals are
 * its own), from the queue here.
 */

// The accounts to go on with, read once per agent and account, again after a minute.

type Entry = { at: number; list: LimitFallback[] | null };
const fallbacks = new Map<string, Entry>();
const fallbackListeners = new Set<() => void>();
let version = 0;

const keyOf = (projectId: string | null, agent: AgentKind, account: string | null) =>
  `${projectId ?? ''}|${agent}|${account ?? ''}`;

function load(projectId: string | null, agent: AgentKind, account: string | null) {
  const key = keyOf(projectId, agent, account);
  const entry = fallbacks.get(key);
  if (entry && Date.now() - entry.at < 60_000) return;
  fallbacks.set(key, { at: Date.now(), list: entry?.list ?? null });
  void api.limitFallbacks(projectId, agent, account).then(
    (list) => {
      fallbacks.set(key, { at: Date.now(), list });
      version += 1;
      for (const listener of fallbackListeners) listener();
    },
    () => {},
  );
}

/** The fallbacks of each hit, by folder: empty while they load. */
export function useFallbacks(hits: LimitHit[]): Map<string, LimitFallback[]> {
  useSyncExternalStore(
    (listener) => {
      fallbackListeners.add(listener);
      return () => fallbackListeners.delete(listener);
    },
    () => version,
  );
  const wanted = hits.map((h) => keyOf(h.projectId, h.agent, h.account)).join(',');
  useEffect(() => {
    for (const h of hits) load(h.projectId, h.agent, h.account);
    // `wanted` says which hits: the list is read again only when they change.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  return new Map(hits.map((h) => [h.folder, fallbacks.get(keyOf(h.projectId, h.agent, h.account))?.list ?? []]));
}

/** The fallbacks of one hit, read now. */
export function fallbacksOf(hit: LimitHit): Promise<LimitFallback[]> {
  return api.limitFallbacks(hit.projectId, hit.agent, hit.account);
}

// Handovers, opened by the project's view.

export type Handover = {
  projectId: string;
  folder: string;
  agent: AgentKind;
  account: string;
  prompt: string;
  /** The tab's title: "Claude Code · pm@client.io". */
  title: string;
  /** The model it goes on with (OpenCode's or Kilo's default model in AVA), when one is set. */
  model?: string | null;
};

const queue = new Map<string, Handover[]>();
const listeners = new Set<() => void>();

export function queueHandover(handover: Handover) {
  queue.set(handover.projectId, [...(queue.get(handover.projectId) ?? []), handover]);
  for (const listener of listeners) listener();
}

/** The handovers waiting for a project, taken: its view opens them. */
export function takeHandovers(projectId: string): Handover[] {
  const list = queue.get(projectId) ?? [];
  queue.delete(projectId);
  return list;
}

export function onHandovers(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Hands the work of `hit` over to `to`: the prompt from the task and the folder's changes, then a new agent tab in
 * the same folder, opened by the project's view (`takeHandovers`).
 */
export async function handOver(hit: LimitHit, to: LimitFallback, projectId: string, taskId: string | null) {
  const prompt = await api.limitHandover(projectId, hit.folder, taskId ?? hit.taskId, hit.agent);
  queueHandover({
    projectId,
    folder: hit.folder,
    agent: to.agent,
    account: to.accountId,
    prompt,
    title: to.label,
    model: to.model ?? null,
  });
}
