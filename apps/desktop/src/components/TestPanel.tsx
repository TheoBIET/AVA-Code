import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  ArrowElbowDownRightIcon,
  ArrowsInLineVerticalIcon,
  BugIcon,
  CaretRightIcon,
  CheckCircleIcon,
  CircleDashedIcon,
  CircleNotchIcon,
  MagnifyingGlassIcon,
  MinusCircleIcon,
  PlayIcon,
  SquareIcon,
  TerminalWindowIcon,
  XCircleIcon,
} from '@getnothing/icons';
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import type { Project, TestNode, TestRunner } from '@/lib/api';
import { commandShortcut } from '@/lib/commands';
import { debugTest } from '@/lib/testDebug';
import {
  type TestResult,
  type TestStatus,
  flatten,
  loadTests,
  runTests,
  statusOf,
  stopTests,
  useTests,
} from '@/lib/testing';

import { FileIcon } from './FileExplorer';
import { IconButton } from './ui';

const RUNNERS: Record<TestRunner['kind'], string> = {
  vitest: 'Vitest',
  jest: 'Jest',
  pytest: 'pytest',
  cargo: 'cargo test',
};

/**
 * Testing, in the explorer: each runner's tests as a tree (file › suite › test) with their last outcome; run all, a
 * file, a suite or one test, the failed ones again; a failure's message and where it happened; the output as it comes.
 */
export function TestPanel({
  project,
  onOpenFile,
}: {
  project: Project;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const tests = useTests(project.id);
  const [query, setQuery] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [showOutput, setShowOutput] = useState(false);
  const outputRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    void loadTests(project.id);
  }, [project.id, project.workspace]);

  // The output follows what comes in.
  useEffect(() => {
    const pre = outputRef.current;
    if (pre) pre.scrollTop = pre.scrollHeight;
  }, [tests.output, showOutput]);

  const runners = useMemo(() => tests.runners ?? [], [tests.runners]);
  const q = query.trim().toLowerCase();
  const all = useMemo(() => runners.flatMap((r) => flatten(r.items)), [runners]);
  const failed = all.filter((n) => n.kind === 'test' && tests.results.get(n.id)?.status === 'failed');
  const running = tests.running.size > 0;
  const chosen = all.find((n) => n.id === selected) ?? null;
  const chosenResult = chosen ? tests.results.get(chosen.id) : undefined;

  /** A node shows when it, a node inside it, or a node around it matches the filter. */
  const matches = (node: TestNode): boolean =>
    !q || node.label.toLowerCase().includes(q) || node.children.some(matches);

  function toggle(id: string) {
    setClosed((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function rows(nodes: TestNode[], depth: number): ReactNode {
    return nodes.filter(matches).map((node) => {
      const open = Boolean(q) || !closed.has(node.id);
      const status = statusOf(node, tests.results);
      const result = node.kind === 'test' ? tests.results.get(node.id) : undefined;
      return (
        <Fragment key={node.id}>
          <div
            role="treeitem"
            aria-selected={selected === node.id}
            aria-expanded={node.kind === 'test' ? undefined : open}
            tabIndex={-1}
            data-test={node.id}
            onClick={() => {
              setSelected(node.id);
              if (node.kind === 'test' || node.kind === 'suite') onOpenFile(node.file, node.line ?? undefined);
              else toggle(node.id);
            }}
            onDoubleClick={() => node.kind === 'file' && onOpenFile(node.file)}
            style={{ paddingLeft: depth * 12 + 6 }}
            className={`group flex h-row-tree cursor-pointer items-center gap-1.5 rounded-[7px] pr-1 text-[13px] ${
              selected === node.id ? 'bg-accent-soft' : 'hover:bg-hover'
            }`}
          >
            {node.kind === 'test' ? (
              <span className="size-3.5 shrink-0" />
            ) : (
              <button
                type="button"
                aria-label={open ? 'Fold' : 'Unfold'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(node.id);
                }}
                className="grid size-3.5 shrink-0 place-items-center"
              >
                <CaretRightIcon
                  className={`size-3.5 text-faint transition-transform duration-100 ${open ? 'rotate-90' : ''}`}
                />
              </button>
            )}
            <StatusIcon status={status} />
            {node.kind === 'file' && <FileIcon name={node.label} className="size-4 shrink-0" />}
            <span
              className={`min-w-0 flex-1 truncate ${node.kind === 'test' ? '' : 'font-medium'} ${
                status === 'failed' && node.kind === 'test' ? 'text-danger' : ''
              }`}
              title={node.kind === 'file' ? node.file : node.label}
            >
              {node.label}
            </span>
            {result?.durationMs != null && (
              <span className="num shrink-0 text-[11px] text-faint group-hover:hidden">
                {duration(result.durationMs)}
              </span>
            )}
            <span className="hidden shrink-0 items-center group-hover:flex">
              <IconButton
                label={`Run ${node.kind === 'file' ? 'the tests in this file' : node.label}`}
                size="sm"
                disabled={status === 'running'}
                onClick={(e) => {
                  e.stopPropagation();
                  void runTests(project.id, [node]);
                }}
              >
                <PlayIcon className="size-3.5" />
              </IconButton>
              <IconButton
                label={`Debug ${node.kind === 'file' ? 'the tests in this file' : node.label}`}
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  void debugTest(project.id, node);
                }}
              >
                <BugIcon className="size-3.5" />
              </IconButton>
              <IconButton
                label="Go to the test"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenFile(node.file, node.line ?? undefined);
                }}
              >
                <ArrowElbowDownRightIcon className="size-3.5" />
              </IconButton>
            </span>
          </div>
          {open && node.children.length > 0 && rows(node.children, depth + 1)}
        </Fragment>
      );
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 px-2 pb-1.5">
        <div className="relative min-w-0 flex-1">
          <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint" />
          <input
            aria-label="Filter tests"
            placeholder="Filter tests"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-7 w-full rounded-control border border-border-strong bg-panel pr-2 pl-7 text-xs outline-none placeholder:text-faint focus:border-accent"
          />
        </div>
        {running ? (
          <IconButton label="Stop the run" size="sm" onClick={() => void stopTests(project.id)}>
            <SquareIcon className="size-3.5 text-danger" />
          </IconButton>
        ) : (
          <IconButton
            label={`Run all tests${shortcut('testRunAll')}`}
            size="sm"
            disabled={runners.length === 0}
            onClick={() => void runTests(project.id, 'all')}
          >
            <PlayIcon className="size-3.5 text-success" />
          </IconButton>
        )}
        <IconButton
          label={`Re-run failed tests${shortcut('testRerunFailed')}`}
          size="sm"
          disabled={failed.length === 0 || running}
          onClick={() => void runTests(project.id, 'failed')}
        >
          <ArrowCounterClockwiseIcon className="size-3.5" />
        </IconButton>
        <IconButton label="Find the tests again" size="sm" onClick={() => void loadTests(project.id, true)}>
          <ArrowClockwiseIcon className={`size-3.5 ${tests.loading ? 'animate-spin' : ''}`} />
        </IconButton>
        <IconButton
          label="Fold all"
          size="sm"
          onClick={() => setClosed(new Set(all.filter((n) => n.kind !== 'test').map((n) => n.id)))}
        >
          <ArrowsInLineVerticalIcon className="size-3.5" />
        </IconButton>
      </div>

      <Summary tests={tests} total={all.filter((n) => n.kind === 'test').length} />

      <div role="tree" aria-label="Tests" className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {tests.error && <p className="px-2 py-2 text-xs text-danger">{tests.error}</p>}
        {tests.loading && !tests.runners && <p className="px-2 py-2 text-xs text-muted">Looking for tests…</p>}
        {tests.runners && runners.length === 0 && (
          <p className="px-2 py-2 text-xs leading-[17px] text-muted">
            No tests found. AVA looks for Vitest, Jest, pytest and cargo test in this folder and the ones below.
          </p>
        )}
        {runners.map((runner) => (
          <section key={runner.id} aria-label={RUNNERS[runner.kind]} className="mb-1">
            {(runners.length > 1 || runner.error) && (
              <div className="group flex h-7 items-center gap-1.5 px-2 pt-1 text-[11px] font-medium text-faint">
                <span className="truncate">
                  {RUNNERS[runner.kind]}
                  {runner.dir && <span className="font-mono font-normal"> · {runner.dir}</span>}
                </span>
                <span className="ml-auto hidden group-hover:flex">
                  <IconButton
                    label={`Run every ${RUNNERS[runner.kind]} test`}
                    size="sm"
                    disabled={tests.running.has(runner.id)}
                    onClick={() => void runTests(project.id, runner.items)}
                  >
                    <PlayIcon className="size-3" />
                  </IconButton>
                </span>
              </div>
            )}
            {runner.error && <p className="px-2 pb-1 text-[11px] leading-[15px] text-faint">{runner.error}</p>}
            {rows(runner.items, 0)}
          </section>
        ))}
        {q && all.length > 0 && !all.some(matches) && (
          <p className="px-2 py-2 text-xs text-muted">No test matches "{query}".</p>
        )}
      </div>

      {chosen && chosenResult?.status === 'failed' && (
        <Failure node={chosen} result={chosenResult} onOpenFile={onOpenFile} />
      )}

      <div className="border-t border-border">
        <button
          type="button"
          onClick={() => setShowOutput((v) => !v)}
          aria-expanded={showOutput}
          className="flex h-8 w-full items-center gap-1.5 px-3 text-left text-xs text-muted hover:text-foreground"
        >
          <TerminalWindowIcon className="size-3.5" />
          Output
          {running && <CircleNotchIcon className="size-3 animate-spin text-accent-text" />}
          <CaretRightIcon
            className={`ml-auto size-3.5 transition-transform ${showOutput ? '-rotate-90' : 'rotate-90'}`}
          />
        </button>
        {showOutput && (
          <pre
            ref={outputRef}
            className="max-h-56 min-h-24 overflow-auto bg-plate-2 px-3 py-2 font-mono text-[11px] leading-[16px] whitespace-pre-wrap text-muted"
          >
            {tests.output.trim() || 'Nothing run yet.'}
          </pre>
        )}
      </div>
    </div>
  );
}

function shortcut(id: 'testRunAll' | 'testRerunFailed'): string {
  const keys = commandShortcut(id);
  return keys ? ` (${keys})` : '';
}

function duration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

function Summary({ tests, total }: { tests: ReturnType<typeof useTests>; total: number }) {
  const s = tests.summary;
  if (tests.running.size > 0) {
    return (
      <p className="flex items-center gap-1.5 px-3.5 pb-1.5 text-[11px] text-muted">
        <CircleNotchIcon className="size-3 animate-spin text-accent-text" />
        Running…
      </p>
    );
  }
  if (!s) {
    if (!tests.runners || total === 0) return null;
    return <p className="px-3.5 pb-1.5 text-[11px] text-faint">{total} tests</p>;
  }
  return (
    <p className="num flex items-center gap-2.5 px-3.5 pb-1.5 text-[11px] text-muted">
      {s.failed > 0 && <span className="text-danger">{s.failed} failed</span>}
      <span className={s.failed === 0 ? 'text-success' : ''}>{s.passed} passed</span>
      {s.skipped > 0 && <span>{s.skipped} skipped</span>}
      <span className="ml-auto text-faint">{duration(s.ms)}</span>
    </p>
  );
}

function StatusIcon({ status }: { status: TestStatus }) {
  const common = 'size-3.5 shrink-0';
  if (status === 'passed') return <CheckCircleIcon title="Passed" className={`${common} text-success`} />;
  if (status === 'failed') return <XCircleIcon title="Failed" className={`${common} text-danger`} />;
  if (status === 'skipped') return <MinusCircleIcon title="Skipped" className={`${common} text-faint`} />;
  if (status === 'running')
    return <CircleNotchIcon title="Running" className={`${common} animate-spin text-accent-text`} />;
  return <CircleDashedIcon title="Not run" className={`${common} text-faint/70`} />;
}

/** A failed test's message, and where it failed. */
function Failure({
  node,
  result,
  onOpenFile,
}: {
  node: TestNode;
  result: TestResult;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const where = result.location ?? (node.line ? { file: node.file, line: node.line } : null);
  return (
    <div className="flex max-h-[40%] min-h-0 flex-col border-t border-border">
      <div className="flex h-8 shrink-0 items-center gap-1.5 px-3 text-xs">
        <XCircleIcon className="size-3.5 shrink-0 text-danger" />
        <span className="min-w-0 flex-1 truncate font-medium" title={node.label}>
          {node.label}
        </span>
        {where && (
          <button
            type="button"
            onClick={() => onOpenFile(where.file, where.line)}
            className="shrink-0 rounded-chip px-1.5 py-0.5 font-mono text-[11px] text-accent-text hover:bg-hover"
            title="Go to where it failed"
          >
            {where.file.split('/').pop()}:{where.line}
          </button>
        )}
      </div>
      <pre className="min-h-0 overflow-auto bg-plate-2 px-3 py-2 font-mono text-[11px] leading-[16px] whitespace-pre-wrap text-foreground">
        {result.message ?? 'Failed, without a message.'}
      </pre>
    </div>
  );
}
