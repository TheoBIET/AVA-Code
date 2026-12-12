import { listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';

import { type PullCi, api } from './api';
import { native } from './native';

export * from './ciState';

/**
 * The CI loop in the UI: the backend watches the pull requests and their checks (`ci.rs`, which polls and backs off by
 * itself) and tells when they change; one store for the whole window, so the cards, the task modal, the sidebar's
 * sessions and the inbox read the same list.
 */

let current: readonly PullCi[] = [];
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function set(next: readonly PullCi[]) {
  current = next;
  for (const listener of listeners) listener();
}

export function reloadCi(): Promise<void> {
  return api.ciStatus().then(set, () => {});
}

function follow(): () => void {
  void reloadCi();
  if (!native) return () => {};
  const off = listen('ci-changed', () => void reloadCi());
  return () => void off.then((f) => f());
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

/** Every pull request watched, with its checks. */
export function usePulls(): readonly PullCi[] {
  return useSyncExternalStore(subscribe, () => current);
}

/** Asks the backend to look at a pull request again now (when its task opens, or by hand). */
export function refreshCi(url: string | null) {
  void api.ciRefresh(url).catch(() => {});
}
