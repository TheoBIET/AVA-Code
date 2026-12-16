import {
  ArrowClockwiseIcon,
  ArrowsInLineVerticalIcon,
  CaretRightIcon,
  CircleNotchIcon,
  InfoIcon,
  MagnifyingGlassIcon,
  WarningIcon,
  XCircleIcon,
} from '@getnothing/icons';
import { type KeyboardEvent, useMemo, useState } from 'react';

import type { Project } from '@/lib/api';
import type { Diagnostic } from '@/lib/diagnostics';
import { baseName } from '@/lib/format';
import type { IconComponent } from '@/lib/icons';
import { countOf, filterProblems, useProjectProblems } from '@/lib/projectProblems';
import type { OpenOptions } from '@/lib/useEditor';

import { FileIcon } from './FileExplorer';
import { IconButton } from './ui';

type Severity = Diagnostic['severity'];

const SEVERITIES: { id: Severity; one: string; many: string; icon: IconComponent; tone: string }[] = [
  { id: 'error', one: 'error', many: 'errors', icon: XCircleIcon, tone: 'text-danger' },
  { id: 'warning', one: 'warning', many: 'warnings', icon: WarningIcon, tone: 'text-warning' },
  { id: 'info', one: 'note', many: 'notes', icon: InfoIcon, tone: 'text-accent-text' },
];

const counted = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * Problems, in the explorer: what the project's own linters and the language servers find in the whole folder, by file,
 * filtered by text and severity. A click goes to the place. The linters run again after a save while the view shows.
 */
export function ProblemsPanel({
  project,
  root,
  onOpenFile,
}: {
  project: Project;
  /** The open folder: the project's, or its session's. */
  root: string;
  onOpenFile: (path: string, options?: OpenOptions) => void;
}) {
  const { files, result, running, error, refresh } = useProjectProblems(project.id, root);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState<ReadonlySet<Severity>>(new Set<Severity>(['error', 'warning', 'info']));
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const rows = useMemo(() => filterProblems(files, query, shown), [files, query, shown]);

  function flip<T>(set: ReadonlySet<T>, value: T): Set<T> {
    const next = new Set(set);
    if (!next.delete(value)) next.add(value);
    return next;
  }

  /** The arrows move between the rows, as in the file tree. */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const at = items.findIndex((item) => item === document.activeElement);
    items[Math.max(0, Math.min(items.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    event.preventDefault();
  }

  const found = files.length > 0;
  const none = result && result.linters.length === 0 && result.failures.length === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 px-2 pb-1.5">
        <div className="relative min-w-0 flex-1">
          <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint" />
          <input
            aria-label="Filter problems"
            placeholder="Filter problems"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-7 w-full rounded-control border border-border-strong bg-panel pr-2 pl-7 text-xs outline-none placeholder:text-faint focus:border-accent"
          />
        </div>
        <IconButton label="Look for problems again" size="sm" disabled={running} onClick={refresh}>
          <ArrowClockwiseIcon className="size-3.5" />
        </IconButton>
        <IconButton label="Fold all" size="sm" onClick={() => setClosed(new Set(files.map((f) => f.path)))}>
          <ArrowsInLineVerticalIcon className="size-3.5" />
        </IconButton>
      </div>

      <div className="flex h-6 shrink-0 items-center gap-1 px-2 pb-1 text-[11px] text-muted">
        {SEVERITIES.map(({ id, one, many, icon: Icon, tone }) => {
          const count = countOf(files, id);
          if (id === 'info' && count === 0) return null;
          const on = shown.has(id);
          const label = counted(count, one, many);
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              aria-label={label}
              title={`${label}: click to ${on ? 'hide' : 'show'} them`}
              onClick={() => setShown(flip(shown, id))}
              className={`num flex h-5 items-center gap-1 rounded-chip px-1.5 hover:bg-hover ${on ? '' : 'opacity-45'}`}
            >
              <Icon className={`size-3.5 ${count > 0 ? tone : 'text-faint'}`} />
              {count.toLocaleString('en-US')}
            </button>
          );
        })}
        <span className="ml-auto flex min-w-0 items-center gap-1.5 pr-1 text-faint">
          {running && <CircleNotchIcon className="size-3 shrink-0 animate-spin text-accent-text" />}
          <span
            className="truncate"
            title={result ? `The last run took ${(result.ms / 1000).toFixed(1)} s` : undefined}
          >
            {running && !result ? 'Reading the folder…' : result?.linters.join(' · ')}
          </span>
        </span>
      </div>

      {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- its rows take the focus, the arrows move it */}
      <div role="tree" aria-label="Problems" onKeyDown={onKeyDown} className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {error && <p className="px-2 py-2 text-xs text-danger">{error}</p>}
        {result?.failures.map((failure) => (
          <p key={failure} className="px-2 py-1 text-[11px] leading-[15px] break-words text-warning">
            Couldn’t run {failure}
          </p>
        ))}
        {result && result.total > countLinted(result.files) && (
          <p className="px-2 py-1 text-[11px] leading-[15px] text-muted">
            The first {countLinted(result.files).toLocaleString('en-US')} of {result.total.toLocaleString('en-US')}{' '}
            problems, errors first.
          </p>
        )}
        {!found && none && (
          <p className="px-2 py-2 text-xs leading-[17px] text-muted">
            No linter found. AVA runs the project’s own oxlint or ESLint and TypeScript, and Ruff for Python, once their
            packages are installed.
          </p>
        )}
        {!found && result && !none && !error && <p className="px-2 py-2 text-xs text-muted">No problems found.</p>}
        {found && rows.length === 0 && <p className="px-2 py-2 text-xs text-muted">No problem matches the filter.</p>}
        {rows.map(({ path, diagnostics }) => {
          const open = Boolean(query.trim()) || !closed.has(path);
          const name = baseName(path);
          const toggle = () => setClosed(flip(closed, path));
          return (
            <div key={path} role="group" aria-label={path}>
              <div
                role="treeitem"
                aria-expanded={open}
                aria-selected={false}
                tabIndex={0}
                title={path}
                onClick={toggle}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') toggle();
                  else if (e.key === 'ArrowLeft' && open) toggle();
                  else if (e.key === 'ArrowRight' && !open) toggle();
                  else return;
                  e.preventDefault();
                }}
                className="flex h-row-tree cursor-pointer items-center gap-1.5 rounded-[7px] pr-2 pl-1.5 text-[13px] hover:bg-hover"
              >
                <CaretRightIcon
                  className={`size-3.5 shrink-0 text-faint transition-transform duration-100 ${open ? 'rotate-90' : ''}`}
                />
                <FileIcon name={name} className="size-4 shrink-0" />
                <span className="shrink-0 font-medium">{name}</span>
                <span className="min-w-0 flex-1 truncate text-[11px] text-faint">
                  {path.slice(0, -name.length - 1)}
                </span>
                <span className="num shrink-0 text-[11px] text-faint">{diagnostics.length}</span>
              </div>
              {open &&
                diagnostics.map((d, i) => {
                  const shape = SEVERITIES.find((s) => s.id === d.severity);
                  const key = `${path}:${d.line}:${d.column}:${d.source}:${i}`;
                  const go = (pin: boolean) => {
                    setSelected(key);
                    onOpenFile(path, { pin, line: d.line, column: d.column });
                  };
                  return (
                    <div
                      key={key}
                      role="treeitem"
                      aria-selected={selected === key}
                      tabIndex={0}
                      title={`${d.message}\n${d.source} · line ${d.line}, column ${d.column}`}
                      onClick={() => go(false)}
                      onDoubleClick={() => go(true)}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        e.preventDefault();
                        go(false);
                      }}
                      className={`flex h-row-tree cursor-pointer items-center gap-1.5 rounded-[7px] pr-2 pl-[26px] text-xs ${
                        selected === key ? 'bg-accent-soft' : 'hover:bg-hover'
                      }`}
                    >
                      {shape && <shape.icon className={`size-3.5 shrink-0 ${shape.tone}`} />}
                      <span className="min-w-0 flex-1 truncate">{d.message}</span>
                      <span className="num shrink-0 text-[11px] text-faint">
                        {d.line}:{d.column}
                      </span>
                    </div>
                  );
                })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const countLinted = (files: { diagnostics: Diagnostic[] }[]) => files.reduce((n, f) => n + f.diagnostics.length, 0);
