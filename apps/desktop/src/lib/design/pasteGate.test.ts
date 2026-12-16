import { afterEach, describe, expect, test, vi } from 'vitest';

import { PasteGate } from './pasteGate';

describe('the paste gate', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('the page’s paste event takes a ⌘V before its fallback runs, with its in-place flag', () => {
    vi.useFakeTimers();
    const gate = new PasteGate(120);
    const fallback = vi.fn();
    gate.arm(true, fallback);
    expect(gate.take()).toBe(true);
    vi.advanceTimersByTime(500);
    expect(fallback).not.toHaveBeenCalled();
  });

  test('without the event (a paste from a menu) the fallback reads the clipboard after the wait', () => {
    vi.useFakeTimers();
    const gate = new PasteGate(120);
    const fallback = vi.fn();
    gate.arm(false, fallback);
    vi.advanceTimersByTime(119);
    expect(fallback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fallback).toHaveBeenCalledWith(false);
    // Taken late, nothing was waiting: a plain paste.
    expect(gate.take()).toBe(false);
  });

  test('a second ⌘V replaces the first; dispose drops a waiting one', () => {
    vi.useFakeTimers();
    const gate = new PasteGate(120);
    const first = vi.fn();
    const second = vi.fn();
    gate.arm(false, first);
    gate.arm(true, second);
    vi.advanceTimersByTime(200);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(true);
    const third = vi.fn();
    gate.arm(false, third);
    gate.dispose();
    vi.advanceTimersByTime(200);
    expect(third).not.toHaveBeenCalled();
  });
});
