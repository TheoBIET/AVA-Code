import { CpuIcon, MagnifyingGlassIcon } from '@getnothing/icons';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { type DebugProcess, api, errorMessage } from '@/lib/api';
import { type PickRequest, answerPick, matchingProcesses } from '@/lib/debugAttach';

import { SkeletonList } from './Skeleton';

/** `12 s`, `4 min`, `3 h`, `2 d`: how long a process has run. */
function age(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h`;
  return `${Math.floor(seconds / 86_400)} d`;
}

/** The running processes an attach configuration can join, the newest first: type to filter, Enter attaches. */
export function ProcessPicker({ request }: { request: PickRequest }) {
  const [processes, setProcesses] = useState<DebugProcess[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    api.debugProcesses().then(
      (all) => live && setProcesses(request.node ? all.filter((p) => p.node) : all),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [request]);

  const shown = useMemo(() => matchingProcesses(processes ?? [], query), [processes, query]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((a) => (shown.length ? (a + step + shown.length) % shown.length : 0));
    } else if (event.key === 'Enter') {
      const chosen = shown[active];
      if (chosen) answerPick(chosen.pid);
    } else if (event.key === 'Escape') answerPick(null);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-[fade-in_120ms_ease-out] items-start justify-center bg-black/40 pt-[12vh]"
      onPointerDown={(e) => e.target === e.currentTarget && answerPick(null)}
    >
      <div
        role="dialog"
        aria-label="Pick a process to attach to"
        className="flex max-h-[60vh] w-[min(680px,92vw)] animate-enter flex-col overflow-hidden rounded-xl border border-border-strong bg-panel shadow-[0_24px_64px_rgb(0_0_0/0.45)]"
      >
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
          <MagnifyingGlassIcon className="size-4 shrink-0 text-muted" />
          <input
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the list one asked for, to type in at once
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="debug-processes"
            aria-label="Filter the processes"
            placeholder={request.node ? 'Attach to a Node process…' : 'Attach to a process…'}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
          />
          <span className="shrink-0 truncate text-xs text-faint">{request.name}</span>
        </div>
        <div
          ref={list}
          id="debug-processes"
          role="listbox"
          aria-label="Processes"
          className="min-h-0 flex-1 overflow-auto p-1.5"
        >
          {error && <p className="px-2.5 py-2 text-xs text-danger">{error}</p>}
          {!processes && !error && <SkeletonList label="Reading the processes" />}
          {processes && shown.length === 0 && (
            <p className="px-2.5 py-2 text-xs text-muted">
              {request.node && processes.length === 0
                ? 'No Node process of yours is running.'
                : `No process matches "${query}".`}
            </p>
          )}
          {shown.map((process, i) => (
            <div
              key={process.pid}
              role="option"
              aria-selected={i === active}
              tabIndex={-1}
              onPointerMove={() => setActive(i)}
              onClick={() => answerPick(process.pid)}
              className={`flex h-9 cursor-default items-center gap-2.5 rounded-control px-2.5 text-[13px] ${
                i === active ? 'bg-accent-soft' : ''
              }`}
            >
              <CpuIcon className="size-4 shrink-0 text-muted" />
              <span className="max-w-[35%] shrink-0 truncate">{process.name}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint" title={process.command}>
                {process.command}
              </span>
              <span className="num shrink-0 text-[11px] text-faint">{age(process.elapsed)}</span>
              <span className="num w-12 shrink-0 text-right font-mono text-[11px] text-muted">{process.pid}</span>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
