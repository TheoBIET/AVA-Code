import { useEffect } from 'react';

import { api } from './api';

const TICK = 30;
/** Without a key, a click or the mouse for this long, one is away. */
const IDLE = 120_000;

/** Today in local time, as `YYYY-MM-DD`. */
export function localDay(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Counts the time spent on a project, as WakaTime does: while the window has focus and one is not idle. Saved every
 * five minutes and when the project closes.
 */
export function useTimeTracking(projectId: string, active: boolean) {
  useEffect(() => {
    if (!active) return undefined;
    let last = Date.now();
    let pending = 0;
    const touch = () => {
      last = Date.now();
    };
    const events = ['keydown', 'mousedown', 'mousemove', 'wheel'] as const;
    for (const event of events) window.addEventListener(event, touch, { passive: true });
    const tick = window.setInterval(() => {
      if (document.hasFocus() && Date.now() - last < IDLE) pending += TICK;
    }, TICK * 1000);
    const flush = () => {
      if (pending === 0) return;
      void api.trackTime(projectId, localDay(), pending).catch(() => {});
      pending = 0;
    };
    const saver = window.setInterval(flush, 5 * 60_000);
    window.addEventListener('beforeunload', flush);
    return () => {
      flush();
      for (const event of events) window.removeEventListener(event, touch);
      window.removeEventListener('beforeunload', flush);
      window.clearInterval(tick);
      window.clearInterval(saver);
    };
  }, [projectId, active]);
}
