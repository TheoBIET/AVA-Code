import { CircleNotchIcon, WarningIcon, XCircleIcon } from '@getnothing/icons';

import { openProblems, useProblems } from '@/lib/diagnostics';

/** The open file's errors and warnings, from the project's own linters; a click lists them. */
export function ProblemsSegment() {
  const problems = useProblems();
  if (!problems) return null;
  const { errors, warnings, linters, running } = problems;
  const title = linters.length
    ? `${errors} errors, ${warnings} warnings from ${linters.join(', ')}`
    : 'No linter found for this file in the project';
  return (
    <button
      type="button"
      title={title}
      onClick={openProblems}
      className="flex h-6 items-center gap-2.5 rounded-md px-2 text-muted hover:bg-hover hover:text-foreground"
    >
      <span className={`flex items-center gap-1 ${errors ? 'text-danger' : ''}`}>
        <XCircleIcon className="size-3.5" />
        <span className="tabular-nums">{errors}</span>
      </span>
      <span className={`flex items-center gap-1 ${warnings ? 'text-warning' : ''}`}>
        <WarningIcon className="size-3.5" />
        <span className="tabular-nums">{warnings}</span>
      </span>
      {running && <CircleNotchIcon className="size-3.5 animate-spin text-faint" />}
      <span className="text-faint">{linters.length ? linters.join(' · ') : 'No linter'}</span>
    </button>
  );
}
