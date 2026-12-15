import { useContext, useEffect, useMemo, useSyncExternalStore } from 'react';

import { api, errorMessage } from './api';
import { ActiveProject } from './commands';
import type { Diagnostic } from './diagnostics';
import { watchFolder } from './folderWatch';
import { onPublished, type Published, publishedProblems, publishedVersion, type ServerProblem } from './lspProblems';

/**
 * The problems of the open folder: the project's own linters over all of it (`lint_project.rs`), and what the language
 * servers say. The linters run when the Problems view shows, again after files change while it does, never hidden.
 */
export type FileProblems = { path: string; diagnostics: Diagnostic[] };

export type ProjectProblems = {
  linters: string[];
  files: FileProblems[];
  /** How many the linters found, when the list stops before. */
  total: number;
  /** The linters that could not run, and why. */
  failures: string[];
  ms: number;
};

type State = { result: ProjectProblems | null; running: boolean; error: string | null };

type Entry = {
  state: State;
  projectId: string;
  /** How many views show it. */
  shown: number;
  /** Files changed since the last run began. */
  stale: boolean;
  timer: number | undefined;
};

/** How long files stay still before a run: a save, or an agent's string of them. */
const SETTLE = 1500;

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const NONE: State = { result: null, running: false, error: null };

function update(entry: Entry, change: Partial<State>) {
  entry.state = { ...entry.state, ...change };
  for (const listener of listeners) listener();
}

/** Asked again after a wait: files change meanwhile. */
const outdated = (entry: Entry) => entry.stale && entry.shown > 0;

async function run(entry: Entry) {
  window.clearTimeout(entry.timer);
  // The one going ends first; what changed meanwhile is read after it.
  if (entry.state.running) {
    entry.stale = true;
    return;
  }
  entry.stale = false;
  update(entry, { running: true, error: null });
  try {
    update(entry, { result: await api.lintProject(entry.projectId), running: false });
  } catch (e) {
    update(entry, { running: false, error: errorMessage(e) });
  }
  if (outdated(entry)) void run(entry);
}

const LINTED = /\.(?:[cm]?[jt]sx?|vue|svelte|pyi?)$/;
const CONFIGS =
  /^(?:tsconfig.*\.json|package\.json|\.?oxlintrc\.jsonc?|oxlint\.config\..+|\.eslintrc.*|\.?ruff\.toml|pyproject\.toml)$/;
const BUILT = /(?:^|\/)(?:node_modules|dist|build|target|coverage|\.next|\.turbo|\.venv)\//;

/** Whether a file that changed can change the linters' word: their own caches and what a build writes cannot. */
export function matters(path: string): boolean {
  return !BUILT.test(path) && (LINTED.test(path) || CONFIGS.test(path.slice(path.lastIndexOf('/') + 1)));
}

function entryOf(projectId: string, root: string): Entry {
  const key = `${projectId}\n${root}`;
  const known = entries.get(key);
  if (known) return known;
  const entry: Entry = { state: NONE, projectId, shown: 0, stale: true, timer: undefined };
  entries.set(key, entry);
  watchFolder(projectId, (change) => {
    if (!change.paths.some(matters)) return;
    entry.stale = true;
    if (entry.shown === 0) return;
    window.clearTimeout(entry.timer);
    entry.timer = window.setTimeout(() => entry.shown > 0 && void run(entry), SETTLE);
  });
  return entry;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The folder's problems, kept up to date while the component shows in the project on screen. */
export function useProjectProblems(projectId: string, root: string) {
  const entry = entryOf(projectId, root);
  const state = useSyncExternalStore(subscribe, () => entry.state);
  const published = useSyncExternalStore(onPublished, publishedVersion);
  const active = useContext(ActiveProject);
  useEffect(() => {
    if (!active) return undefined;
    entry.shown += 1;
    if (entry.stale) void run(entry);
    return () => {
      entry.shown -= 1;
    };
  }, [entry, active]);
  const files = useMemo(
    () => mergeProblems(state.result?.files ?? [], publishedProblems(), root),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the version stands for what the servers published
    [state.result, published, root],
  );
  return { ...state, files, refresh: () => void run(entry) };
}

const SEVERITY = ['error', 'error', 'warning', 'info'] as const;

function fromServer(problem: ServerProblem, language: string): Diagnostic {
  const { start, end } = problem.range;
  let code = problem.code ?? '';
  if (language === 'typescript' && typeof code === 'number') code = `TS${code}`;
  return {
    line: start.line + 1,
    column: start.character + 1,
    endLine: end.line + 1,
    endColumn: end.character + 1,
    severity: SEVERITY[problem.severity ?? 1] ?? 'info',
    message: problem.message,
    source: `${problem.source ?? language} ${code}`.trim(),
  };
}

const isTypes = (d: Diagnostic) => d.source.startsWith('typescript');

/**
 * The linters' problems with the servers', by file. Hints are left out, as in VS Code. A TypeScript file open in an
 * editor has its server's problems in place of tsc's, the same ones but as typed; elsewhere one both found shows once.
 */
export function mergeProblems(linted: FileProblems[], servers: Published[], root: string): FileProblems[] {
  const files = new Map(linted.map((f) => [f.path, f.diagnostics]));
  for (const { path, language, open, list } of servers) {
    if (!path.startsWith(`${root}/`)) continue;
    const relative = path.slice(root.length + 1);
    if (BUILT.test(relative)) continue;
    const before = files.get(relative) ?? [];
    const kept = language === 'typescript' && open ? before.filter((d) => !isTypes(d)) : before;
    const own = list.filter((p) => p.severity !== 4).map((p) => fromServer(p, language));
    const code = (d: Diagnostic) => d.source.slice(d.source.lastIndexOf(' ') + 1);
    const fresh = own.filter(
      (d) => !kept.some((k) => k.line === d.line && k.column === d.column && code(k) === code(d)),
    );
    const all = [...kept, ...fresh].sort((a, b) => a.line - b.line || a.column - b.column);
    if (all.length > 0) files.set(relative, all);
    else files.delete(relative);
  }
  return [...files]
    .map(([path, diagnostics]) => ({ path, diagnostics }))
    .sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)));
}

/** What the view's filter keeps: severities, and a text found in the message, the source or the path. */
export function filterProblems(
  files: FileProblems[],
  text: string,
  shown: ReadonlySet<Diagnostic['severity']>,
): FileProblems[] {
  const q = text.trim().toLowerCase();
  return files.flatMap(({ path, diagnostics }) => {
    const whole = !q || path.toLowerCase().includes(q);
    const kept = diagnostics.filter(
      (d) => shown.has(d.severity) && (whole || `${d.message} ${d.source}`.toLowerCase().includes(q)),
    );
    return kept.length > 0 ? [{ path, diagnostics: kept }] : [];
  });
}

export function countOf(files: FileProblems[], severity: Diagnostic['severity']): number {
  return files.reduce((n, f) => n + f.diagnostics.filter((d) => d.severity === severity).length, 0);
}
