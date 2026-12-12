import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { foregroundInterval } from './interval';

/** A window and a document reduced to what the interval reads: focus, visibility and their events. */
function fakeWindow() {
  const state = { focused: true, hidden: false };
  // `Object.assign` would copy `hidden` once: it is defined as a getter, read at each turn.
  const doc = Object.defineProperty(Object.assign(new EventTarget(), { hasFocus: () => state.focused }), 'hidden', {
    get: () => state.hidden,
  });
  const win = Object.assign(new EventTarget(), {
    setInterval: (run: () => void, ms: number) => setInterval(run, ms),
    clearInterval: (id: number) => clearInterval(id),
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  return {
    blur: () => {
      state.focused = false;
      win.dispatchEvent(new Event('blur'));
    },
    focus: () => {
      state.focused = true;
      win.dispatchEvent(new Event('focus'));
    },
    hide: () => {
      state.hidden = true;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
    show: () => {
      state.hidden = false;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

describe('foregroundInterval', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('runs every turn while AVA is in front', () => {
    fakeWindow();
    const run = vi.fn();
    const stop = foregroundInterval(run, 1000);
    vi.advanceTimersByTime(3000);
    expect(run).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(3000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('skips the turns in the background, then catches up once on coming back', () => {
    const window = fakeWindow();
    const run = vi.fn();
    foregroundInterval(run, 1000);
    window.blur();
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
    window.focus();
    expect(run).toHaveBeenCalledTimes(1);
    // A second focus with no turn missed since does not call again.
    window.focus();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('waits while the window is hidden, focused or not', () => {
    const window = fakeWindow();
    const run = vi.fn();
    foregroundInterval(run, 1000);
    window.hide();
    vi.advanceTimersByTime(2000);
    expect(run).not.toHaveBeenCalled();
    window.show();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not catch up when asked not to, the caller reading again on focus itself', () => {
    const window = fakeWindow();
    const run = vi.fn();
    foregroundInterval(run, 1000, { onReturn: false });
    window.blur();
    vi.advanceTimersByTime(2000);
    window.focus();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps running in the background when told to', () => {
    const window = fakeWindow();
    const run = vi.fn();
    foregroundInterval(run, 1000, { background: true });
    window.blur();
    window.hide();
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
