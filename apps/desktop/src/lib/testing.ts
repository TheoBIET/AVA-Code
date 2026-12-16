import { useSyncExternalStore } from 'react';

import { type TestNode, type TestRunner, type TestTarget, api, errorMessage } from './api';
import { editorPath } from './editorCommands';
import { notify } from './notify';
import { focusedEditor } from './symbols';
import {
  type ParsedResult,
  type ParsedRun,
  type TestLocation,
  parseCargo,
  parseJestReport,
  parsePytest,
  stripAnsi,
} from './testResults';

/**
 * The Testing view's state, per project: the tests found, each one's last result, the run going on and its output.
 * The explorer's Testing view, the editor's gutter and the commands (⌘; A…) share it.
 */
export type TestStatus = 'passed' | 'failed' | 'skipped' | 'running' | 'none';

export type TestResult = {
  status: Exclude<TestStatus, 'none'>;
  durationMs: number | null;
  message: string | null;
  /** From the project's folder. */
  location: TestLocation | null;
};

export type TestsState = {
  runners: TestRunner[] | null;
  loading: boolean;
  error: string | null;
  /** By node id; tests only, files and suites take theirs from them. */
  results: ReadonlyMap<string, TestResult>;
  /** The runners running now. */
  running: ReadonlySet<string>;
  output: string;
  /** The last run: what it counted, how long it took. */
  summary: { passed: number; failed: number; skipped: number; ms: number } | null;
};

const EMPTY: TestsState = {
  runners: null,
  loading: false,
  error: null,
  results: new Map(),
  running: new Set(),
  output: '',
  summary: null,
};

const states = new Map<string, TestsState>();
const roots = new Map<string, string>();
const listeners = new Set<() => void>();

function get(projectId: string): TestsState {
  return states.get(projectId) ?? EMPTY;
}

function set(projectId: string, change: Partial<TestsState>) {
  states.set(projectId, { ...get(projectId), ...change });
  for (const listener of listeners) listener();
}

export function subscribeTests(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function testsOf(projectId: string): TestsState {
  return get(projectId);
}

export function useTests(projectId: string): TestsState {
  return useSyncExternalStore(subscribeTests, () => get(projectId));
}

/** The project's folder (its session's), so reports' absolute paths read from it. */
export function setTestsRoot(projectId: string, root: string | null) {
  if (root) roots.set(projectId, root);
}

/** Finds the project's tests (cached by the backend unless `refresh`). */
export async function loadTests(projectId: string, refresh = false): Promise<void> {
  const state = get(projectId);
  if (state.loading || (!refresh && state.runners)) return;
  set(projectId, { loading: true, error: null });
  try {
    const runners = await api.testDiscover(projectId, refresh);
    set(projectId, { runners, loading: false });
  } catch (e) {
    set(projectId, { loading: false, error: errorMessage(e) });
  }
}

/** Every node under (and including) these, flattened. */
export function flatten(nodes: TestNode[]): TestNode[] {
  return nodes.flatMap((n) => [n, ...flatten(n.children)]);
}

const leaves = (node: TestNode): TestNode[] => (node.kind === 'test' ? [node] : node.children.flatMap(leaves));

/** A file's or a suite's state from its tests': failed wins, then running, then passed once all have. */
export function statusOf(node: TestNode, results: ReadonlyMap<string, TestResult>): TestStatus {
  if (node.kind === 'test') return results.get(node.id)?.status ?? 'none';
  const all = leaves(node).map((leaf) => results.get(leaf.id)?.status ?? 'none');
  if (all.length === 0) return 'none';
  if (all.includes('running')) return 'running';
  if (all.includes('failed')) return 'failed';
  if (all.every((s) => s === 'skipped')) return 'skipped';
  if (all.every((s) => s === 'passed' || s === 'skipped')) return 'passed';
  return 'none';
}

export function runnerOf(projectId: string, node: TestNode): TestRunner | undefined {
  return get(projectId).runners?.find((r) => node.id.startsWith(`${r.id}::`));
}

/** What a runner is given to run a node: a file, a suite and what it holds, or one test. */
export function targetOf(runner: TestRunner, node: TestNode): TestTarget {
  if (node.kind === 'test') return { file: node.file, name: node.name, exact: true, group: node.group };
  if (node.kind === 'suite') return { file: node.file, name: node.name, exact: false, group: node.group };
  // A Rust file runs by its module path (none for the crate's root: the whole target).
  if (runner.kind === 'cargo') return { file: node.file, name: node.name || null, exact: false, group: node.group };
  return { file: node.file, name: null, exact: false, group: null };
}

/** The key a result and a test share: the file and the name for Vitest and Jest, the name for the others. */
function keyOf(kind: TestRunner['kind'], file: string | null, name: string): string {
  return kind === 'vitest' || kind === 'jest' ? `${file ?? ''}\u0000${name}` : name;
}

function parse(runner: TestRunner, output: string, report: string | null): ParsedRun {
  if (runner.kind === 'pytest') return parsePytest(output);
  if (runner.kind === 'cargo') return parseCargo(output);
  return report ? parseJestReport(report) : { results: [], fileFailures: [] };
}

/** An absolute path, or one from the runner's folder, from the project's folder. */
function fromRoot(projectId: string, runner: TestRunner, path: string): string {
  const root = roots.get(projectId);
  if (root && path.startsWith(`${root}/`)) return path.slice(root.length + 1);
  if (path.startsWith('/')) return path;
  // cargo writes paths from the workspace, pytest from its folder.
  return runner.dir && !path.startsWith(`${runner.dir}/`) ? `${runner.dir}/${path}` : path;
}

/** Runs tests: every runner's (`all`), the failed ones again, or these nodes. */
export async function runTests(projectId: string, what: 'all' | 'failed' | TestNode[]): Promise<void> {
  let state = get(projectId);
  if (!state.runners) {
    await loadTests(projectId);
    state = get(projectId);
  }
  const runners = state.runners ?? [];
  let plan: { runner: TestRunner; nodes: TestNode[] }[];
  if (what === 'all') {
    plan = runners.map((runner) => ({ runner, nodes: [] }));
  } else {
    const nodes =
      what === 'failed'
        ? runners.flatMap((r) => flatten(r.items)).filter((n) => state.results.get(n.id)?.status === 'failed')
        : what;
    if (nodes.length === 0) {
      notify.info(what === 'failed' ? 'No failed tests' : 'No tests to run', 'Nothing to run again.');
      return;
    }
    plan = runners
      .map((runner) => ({ runner, nodes: nodes.filter((n) => runnerOf(projectId, n) === runner) }))
      .filter((p) => p.nodes.length > 0);
  }
  plan = plan.filter((p) => !state.running.has(p.runner.id));
  if (plan.length === 0) return;

  // What runs shows as running at once.
  const results = new Map(state.results);
  const involved = plan.flatMap(({ runner, nodes }) =>
    nodes.length ? nodes.flatMap(leaves) : runner.items.flatMap(leaves),
  );
  for (const leaf of involved)
    results.set(leaf.id, { status: 'running', durationMs: null, message: null, location: null });
  const running = new Set(state.running);
  for (const { runner } of plan) running.add(runner.id);
  set(projectId, { results, running, output: '', summary: null });

  const started = performance.now();
  const counts = { passed: 0, failed: 0, skipped: 0 };
  await Promise.all(
    plan.map(async ({ runner, nodes }) => {
      const label = `${runner.kind}${runner.dir ? ` · ${runner.dir}` : ''}`;
      const append = (chunk: string) => set(projectId, { output: get(projectId).output + stripAnsi(chunk) });
      append(`\n▶ ${label}\n`);
      let parsed: ParsedRun = { results: [], fileFailures: [] };
      let stopped = false;
      try {
        const out = await api.testRun(
          projectId,
          runner.id,
          nodes.map((n) => targetOf(runner, n)),
          append,
        );
        stopped = out.stopped;
        parsed = parse(runner, out.output, out.report);
      } catch (e) {
        append(`\n${errorMessage(e)}\n`);
        notify.error('Couldn’t run the tests', e);
      }
      apply(
        projectId,
        runner,
        nodes.length ? nodes.flatMap(leaves) : runner.items.flatMap(leaves),
        parsed,
        stopped,
        counts,
      );
    }),
  );
  set(projectId, { summary: { ...counts, ms: Math.round(performance.now() - started) } });
}

/** A run's results on its tests; those it did not report go back to not run. */
function apply(
  projectId: string,
  runner: TestRunner,
  ran: TestNode[],
  parsed: ParsedRun,
  stopped: boolean,
  counts: { passed: number; failed: number; skipped: number },
) {
  const state = get(projectId);
  const byKey = new Map<string, ParsedResult>();
  for (const r of parsed.results) {
    const file = r.file ? fromRoot(projectId, runner, r.file) : null;
    byKey.set(keyOf(runner.kind, file, r.name), r);
  }
  const failedFiles = new Map(parsed.fileFailures.map((f) => [fromRoot(projectId, runner, f.file), f.message]));
  const results = new Map(state.results);
  for (const leaf of ran) {
    const hit = byKey.get(keyOf(runner.kind, leaf.file, leaf.name));
    const fileFailure = failedFiles.get(leaf.file);
    if (hit) {
      counts[hit.status] += 1;
      results.set(leaf.id, {
        status: hit.status,
        durationMs: hit.durationMs,
        message: hit.message,
        location: hit.location
          ? { file: fromRoot(projectId, runner, hit.location.file), line: hit.location.line }
          : null,
      });
    } else if (fileFailure !== undefined && !stopped) {
      counts.failed += 1;
      results.set(leaf.id, { status: 'failed', durationMs: null, message: fileFailure, location: null });
    } else {
      results.delete(leaf.id);
    }
  }
  const running = new Set(state.running);
  running.delete(runner.id);
  set(projectId, { results, running });
}

export async function stopTests(projectId: string): Promise<void> {
  for (const runner of get(projectId).running) await api.testStop(projectId, runner).catch(() => {});
}

/** The tests and suites declared in a file, with a line: the editor's gutter shows them. */
export function testsInFile(projectId: string, file: string): TestNode[] {
  return (get(projectId).runners ?? [])
    .flatMap((r) => flatten(r.items))
    .filter((n) => n.kind !== 'file' && n.file === file && n.line !== null);
}

/** The innermost test or suite whose declaration is at or above a line of a file. */
export function testAt(projectId: string, file: string, line: number): TestNode | null {
  const candidates = testsInFile(projectId, file).filter((n) => (n.line ?? 0) <= line);
  return candidates.sort((a, b) => (b.line ?? 0) - (a.line ?? 0))[0] ?? null;
}

/** A file's own node: to run every test in it. */
export function fileNode(projectId: string, file: string): TestNode | null {
  for (const runner of get(projectId).runners ?? []) {
    const node = runner.items.find((n) => n.file === file);
    if (node) return node;
  }
  return null;
}

/** Whether a file may hold tests, by its name or (Rust) its text: the editor asks for the tests only then. */
export function looksLikeTests(path: string, text: string): boolean {
  const name = path.split('/').pop() ?? path;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(name) || path.includes('__tests__/')) return true;
  if (/^test_.*\.py$|_test\.py$/.test(name)) return true;
  return name.endsWith('.rs') && text.includes('#[test]');
}

/** ⌘; F and ⌘; C: the tests of the file in the focused editor, or the one the cursor is in. */
export async function runTestsInEditor(projectId: string, what: 'file' | 'cursor'): Promise<void> {
  const view = focusedEditor();
  const path = view ? editorPath(view) : null;
  if (!view || !path) {
    notify.info('No file open', 'Open a test file in the editor first.');
    return;
  }
  await loadTests(projectId);
  const line = view.state.doc.lineAt(view.state.selection.main.head).number;
  const node = what === 'file' ? fileNode(projectId, path) : testAt(projectId, path, line);
  if (!node) {
    notify.info('No test here', what === 'file' ? 'AVA found no tests in this file.' : 'Put the cursor in a test.');
    return;
  }
  await runTests(projectId, [node]);
}
