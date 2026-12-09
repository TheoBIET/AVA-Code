import { useSyncExternalStore } from 'react';

/** One problem in a file, from a linter; lines and columns from 1. */
export type Diagnostic = {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  source: string;
};

export type LintResult = { linters: string[]; diagnostics: Diagnostic[] };

/** The open file's problems, for the status bar; null when no file is shown. */
export type Problems = {
  path: string;
  linters: string[];
  errors: number;
  warnings: number;
  running: boolean;
};

let current: Problems | null = null;
const listeners = new Set<() => void>();

export function setProblems(problems: Problems | null) {
  current = problems;
  for (const listener of listeners) listener();
}

export function useProblems(): Problems | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

const OPEN_PANEL = 'ava:problems';

/** Asks the editor to show its list of problems. */
export function openProblems() {
  window.dispatchEvent(new Event(OPEN_PANEL));
}

export function onOpenProblems(handler: () => void) {
  window.addEventListener(OPEN_PANEL, handler);
  return () => window.removeEventListener(OPEN_PANEL, handler);
}
