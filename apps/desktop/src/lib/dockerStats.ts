import { useEffect, useSyncExternalStore } from 'react';

import { foregroundInterval } from './interval';
import { type DockerStats, dockerStats } from './native';

/** One reading of a container, with network rates worked out from the previous one. */
export type Sample = {
  at: number;
  cpu: number;
  memory: number;
  memoryLimit: number;
  /** Bytes a second. */
  rx: number;
  tx: number;
  pids: number;
};

/** About two and a half minutes of history, one sample every 2.5 s. */
const KEEP = 60;
const EVERY = 2500;

let history = new Map<string, Sample[]>();
let last = new Map<string, DockerStats & { at: number }>();
const listeners = new Set<() => void>();
let users = 0;
let stop: (() => void) | null = null;
let reading = false;

async function poll() {
  if (reading || document.hidden) return;
  reading = true;
  try {
    const at = Date.now();
    const rows = await dockerStats();
    const next = new Map<string, Sample[]>();
    const seen = new Map<string, DockerStats & { at: number }>();
    for (const row of rows) {
      const before = last.get(row.id);
      const seconds = before ? Math.max(0.5, (at - before.at) / 1000) : 1;
      const rate = (now: number, then: number | undefined) =>
        then === undefined ? 0 : Math.max(0, now - then) / seconds;
      const sample: Sample = {
        at,
        cpu: row.cpu,
        memory: row.memory,
        memoryLimit: row.memoryLimit,
        rx: rate(row.netRx, before?.netRx),
        tx: rate(row.netTx, before?.netTx),
        pids: row.pids,
      };
      next.set(row.id, [...(history.get(row.id) ?? []), sample].slice(-KEEP));
      seen.set(row.id, { ...row, at });
    }
    history = next;
    last = seen;
    for (const listener of listeners) listener();
  } catch {
    // Docker stopped: the overview says so.
  } finally {
    reading = false;
  }
}

/** The running containers' recent samples, by container ID; read while a view uses it. */
export function useDockerStats(): Map<string, Sample[]> {
  useEffect(() => {
    users += 1;
    if (users === 1) {
      void poll();
      stop = foregroundInterval(() => void poll(), EVERY);
    }
    return () => {
      users -= 1;
      if (users === 0 && stop !== null) {
        stop();
        stop = null;
      }
    };
  }, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => history,
  );
}

export function formatRate(bytes: number): string {
  if (bytes < 1000) return `${Math.round(bytes)} B/s`;
  if (bytes < 1e6) return `${(bytes / 1e3).toFixed(1)} kB/s`;
  return `${(bytes / 1e6).toFixed(1)} MB/s`;
}

export function formatMemory(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`;
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}
