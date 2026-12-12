import { listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';

import { AGENT_NAMES, api, type WatchdogLevel, type WatchdogStatus } from './api';
import { baseName } from './format';
import { native } from './native';

/**
 * The resource watchdog (watchdog.rs) as the page sees it: its state, followed while something shows it, and the gate
 * an agent start passes (`gateLaunch`). The backend reads the machine and keeps the queue; the page only asks.
 */

let status: WatchdogStatus | null = null;
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function publish(next: WatchdogStatus) {
  status = next;
  for (const listener of listeners) listener();
}

export function refreshWatchdog(): Promise<void> {
  return api.watchdogStatus().then(publish, () => {});
}

/** The backend says each change in the app; the browser demo is asked every two seconds. */
function follow() {
  void refreshWatchdog();
  if (native) {
    const off = listen<WatchdogStatus>('watchdog', (event) => publish(event.payload));
    stop = () => void off.then((unlisten) => unlisten());
  } else {
    const id = window.setInterval(() => void refreshWatchdog(), 2000);
    stop = () => window.clearInterval(id);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) follow();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stop?.();
      stop = null;
    }
  };
}

export function useWatchdog(): WatchdogStatus | null {
  return useSyncExternalStore(subscribe, () => status);
}

export const LEVEL_LABELS: Record<WatchdogLevel, string> = { ok: 'Fine', busy: 'Busy', critical: 'Critical' };

/** A start waiting its turn: its place in line, since when (ms since 1970) and why. */
export type LaunchWait = { ticket: number; position: number; since: number; reason: string };

/** What the gate decided: start, with the ticket to give the backend (null when the watchdog could not be asked). */
export type LaunchGate = { go: true; ticket: number | null } | { go: false };

/** "Claude Code in apple-pay", what a waiting start is called in the queue. */
export function launchLabel(agent: string | null, member: string | null, folder: string | null): string {
  const name = Object.entries(AGENT_NAMES).find(([kind]) => kind === agent)?.[1] ?? 'Agent';
  const who = member === 'orchestrator' ? 'Orchestrator' : `${name}${member ? ' (team member)' : ''}`;
  return folder ? `${who} in ${baseName(folder)}` : who;
}

/**
 * Asks the watchdog before an agent starts. `gate` resolves to start (with the ticket the backend checks) or not
 * (cancelled). While the start waits, `onWait` gets its place in line and why; null once it is decided.
 */
export function gateLaunch(
  projectId: string,
  label: string,
  onWait: (wait: LaunchWait | null) => void,
): { gate: Promise<LaunchGate>; cancel: () => void } {
  let settle: (gate: LaunchGate) => void = () => {};
  const gate = new Promise<LaunchGate>((resolve) => {
    settle = resolve;
  });
  let ticket: number | null = null;
  let done = false;
  let cancelled = false;
  // The line is only read once the ticket was seen in it: an older status must not look like a cancel.
  let seen = false;
  let unsubscribe = () => {};
  const finish = (result: LaunchGate) => {
    if (done) return;
    done = true;
    unsubscribe();
    onWait(null);
    settle(result);
  };
  const check = () => {
    if (ticket === null || !status || done) return;
    if (status.admitted.includes(ticket)) return finish({ go: true, ticket });
    const index = status.queue.findIndex((w) => w.ticket === ticket);
    const waiting = status.queue[index];
    if (!waiting) {
      // Cancelled from the Resources panel.
      if (seen) finish({ go: false });
      return;
    }
    seen = true;
    onWait({
      ticket,
      position: index + 1,
      since: waiting.since,
      reason: status.hold ?? status.reason ?? 'Waiting for resources',
    });
  };
  api.watchdogAdmit(projectId, label).then(
    (admission) => {
      ticket = admission.ticket;
      if (cancelled) {
        void api.watchdogCancel(admission.ticket);
        return finish({ go: false });
      }
      if (!admission.queued) return finish({ go: true, ticket });
      unsubscribe = subscribe(check);
      void refreshWatchdog().then(check);
    },
    // No watchdog to ask: the backend's own gate decides.
    () => finish({ go: true, ticket: null }),
  );
  return {
    gate,
    cancel: () => {
      if (done) return;
      cancelled = true;
      if (ticket !== null) {
        void api.watchdogCancel(ticket).then(publish, () => {});
        finish({ go: false });
      }
    },
  };
}

export function startAnyway(ticket: number) {
  void api.watchdogStartAnyway(ticket).then(publish, () => {});
}

export function cancelLaunch(ticket: number) {
  void api.watchdogCancel(ticket).then(publish, () => {});
}

/** "1st", "2nd", "3rd", "4th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
}
