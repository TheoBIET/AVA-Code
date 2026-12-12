import { useEffect, useRef } from 'react';

/** Whether AVA is in front: its window shown and focused. Polls that only feed the screen wait for it. */
export function isForeground(): boolean {
  return !document.hidden && document.hasFocus();
}

export type IntervalOptions = {
  /** Keep running while AVA is hidden or in the background (time tracking, presence): off by default. */
  background?: boolean;
  /** Run once on coming back to the front when a turn was skipped meanwhile: on by default. Off where the caller
   * already reads again on focus. */
  onReturn?: boolean;
};

/**
 * Calls `run` every `ms` while AVA is in front. Turns that fall while it is hidden or unfocused are skipped, and one
 * call catches up on coming back, so a status bar or a list reads the machine again only when someone can see it.
 * Returns the stop function.
 */
export function foregroundInterval(run: () => void, ms: number, options: IntervalOptions = {}): () => void {
  if (options.background) {
    const id = window.setInterval(run, ms);
    return () => window.clearInterval(id);
  }
  let missed = false;
  const id = window.setInterval(() => {
    if (isForeground()) run();
    else missed = true;
  }, ms);
  const back = () => {
    if (!missed || !isForeground()) return;
    missed = false;
    if (options.onReturn !== false) run();
  };
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', back);
  return () => {
    window.clearInterval(id);
    window.removeEventListener('focus', back);
    document.removeEventListener('visibilitychange', back);
  };
}

/** Calls `effect` now and every `ms` while mounted, skipping the turns AVA spends in the background (see above). */
export function useInterval(effect: () => void, ms: number, options: IntervalOptions = {}) {
  const latest = useRef(effect);
  latest.current = effect;
  const { background, onReturn } = options;
  useEffect(() => {
    latest.current();
    return foregroundInterval(() => latest.current(), ms, { background, onReturn });
  }, [ms, background, onReturn]);
}
