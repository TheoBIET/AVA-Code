import { useEffect } from 'react';

import { type TimeSpent, api, logFailure } from './api';
import { currentBranch } from './branchStatus';

export const TICK = 30;
/** Without a key, a click or the mouse for this long, one is away. */
const IDLE = 120_000;

/** The file on screen in the Code tab, if any: the time goes to it. */
let editing: { file: string; language: string } | null = null;

export function setEditing(file: { file: string; language: string } | null) {
  editing = file;
}

/** Today in local time, as `YYYY-MM-DD`. */
export function localDay(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Calls `onActive` every 30 seconds while the window has focus and one is not idle (no key, click or mouse for two
 * minutes). The one definition of "active" for every counter. Returns the stop function.
 */
export function trackActivity(onActive: () => void): () => void {
  let last = Date.now();
  const touch = () => {
    last = Date.now();
  };
  const events = ['keydown', 'mousedown', 'mousemove', 'wheel'] as const;
  for (const event of events) window.addEventListener(event, touch, { passive: true });
  const tick = window.setInterval(() => {
    if (document.hasFocus() && Date.now() - last < IDLE) onActive();
  }, TICK * 1000);
  return () => {
    for (const event of events) window.removeEventListener(event, touch);
    window.clearInterval(tick);
  };
}

/** Runs a counter's `flush` every five minutes, when the window unloads and when the counter stops. */
export function saveEveryFiveMinutes(flush: () => void): () => void {
  const saver = window.setInterval(flush, 5 * 60_000);
  window.addEventListener('beforeunload', flush);
  return () => {
    flush();
    window.removeEventListener('beforeunload', flush);
    window.clearInterval(saver);
  };
}

/**
 * Counts the time spent on a project, as WakaTime does: while the window has focus and one is not idle. Saved every
 * five minutes and when the project closes.
 */
export function useTimeTracking(projectId: string, active: boolean) {
  useEffect(() => {
    if (!active) return undefined;
    let pending = 0;
    // The same seconds, by file, language and branch.
    let detail = new Map<string, TimeSpent>();
    // And by hour of the day, for the time-of-day chart.
    let hours: Record<string, number> = {};
    const stopTicking = trackActivity(() => {
      pending += TICK;
      const hour = String(new Date().getHours());
      hours[hour] = (hours[hour] ?? 0) + TICK;
      if (!editing) return;
      const branch = currentBranch();
      const key = `${editing.file}\u0000${editing.language}\u0000${branch ?? ''}`;
      const spent = detail.get(key) ?? { file: editing.file, language: editing.language, branch, seconds: 0 };
      spent.seconds += TICK;
      detail.set(key, spent);
    });
    const stopSaving = saveEveryFiveMinutes(() => {
      if (pending === 0) return;
      void api
        .trackTime(projectId, localDay(), pending, [...detail.values()], hours)
        .catch(logFailure('Couldn’t save the time spent'));
      pending = 0;
      detail = new Map();
      hours = {};
    });
    return () => {
      stopSaving();
      stopTicking();
    };
  }, [projectId, active]);
}
