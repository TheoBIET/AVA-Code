import type { ColumnCategory, TaskStatus } from './types';

/** How far along each started status is: the share of the ring filled. */
const FILL: Partial<Record<TaskStatus, number>> = {
  inProgress: 0.25,
  inTesting: 0.5,
  inReview: 0.75,
  waitingForMerge: 0.9,
};

/** A column of a workflow of its own, by what it means. */
const CATEGORY_FILL: Partial<Record<ColumnCategory, number>> = { started: 0.5, review: 0.75 };

/** Backlog dashed, draft dotted. */
const DASHES: Partial<Record<TaskStatus, string>> = { backlog: '2.2 1.6', draft: '0.1 2.4' };

/** The default column each category draws like. */
const LIKE: Record<ColumnCategory, TaskStatus> = {
  backlog: 'backlog',
  todo: 'todo',
  started: 'inProgress',
  review: 'inReview',
  done: 'done',
};

const DEFAULT_IDS = new Set<TaskStatus>([
  'backlog',
  'draft',
  'todo',
  'inProgress',
  'inTesting',
  'inReview',
  'waitingForMerge',
  'done',
]);

/** A pie slice from the top, clockwise, in the ring's middle. */
function slice(share: number): string {
  const angle = share * 2 * Math.PI;
  const x = 7 + 3.5 * Math.sin(angle);
  const y = 7 - 3.5 * Math.cos(angle);
  return `M7 7V3.5A3.5 3.5 0 ${share > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}z`;
}

/**
 * As in Linear. Backlog: a dashed ring. Draft: a dotted ring. Todo: an empty ring. Started: a ring that fills as the
 * work moves on. Done: a filled disc with a check. A column of a project's own workflow draws as its category does.
 */
export function StatusIcon({
  status,
  category,
  className = '',
}: {
  status: TaskStatus;
  /** What the column means, for a column the default workflow lacks. */
  category?: ColumnCategory;
  className?: string;
}) {
  const own = category !== undefined && !DEFAULT_IDS.has(status);
  const shape = own ? LIKE[category] : status;
  const fill = own ? CATEGORY_FILL[category] : FILL[status];
  return (
    <svg viewBox="0 0 14 14" aria-hidden="true" className={`size-3.5 shrink-0 ${className}`}>
      {shape === 'done' && (
        <>
          <circle cx="7" cy="7" r="6" fill="currentColor" />
          <path
            d="m4.5 7.2 1.7 1.7 3.4-3.6"
            fill="none"
            stroke="var(--color-panel)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {shape !== 'done' && (
        <circle
          cx="7"
          cy="7"
          r="5.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray={DASHES[shape]}
          strokeLinecap={shape === 'draft' ? 'round' : undefined}
        />
      )}
      {fill !== undefined && <path d={slice(fill)} fill="currentColor" />}
    </svg>
  );
}

const COLORS: Partial<Record<TaskStatus, string>> = {
  inProgress: 'text-warning',
  inTesting: 'text-warning',
  inReview: 'text-accent',
  waitingForMerge: 'text-success',
  done: 'text-accent',
};

/** The colours a column can be given (`workflow::COLOURS` in the backend), as text classes. */
export const COLUMN_COLOURS: { id: string; label: string; className: string }[] = [
  { id: 'faint', label: 'Grey', className: 'text-faint' },
  { id: 'muted', label: 'Slate', className: 'text-muted' },
  { id: 'accent', label: 'Blue', className: 'text-accent' },
  { id: 'success', label: 'Green', className: 'text-success' },
  { id: 'warning', label: 'Yellow', className: 'text-warning' },
  { id: 'danger', label: 'Red', className: 'text-danger' },
  { id: 'series-2', label: 'Orange', className: 'text-series-2' },
  { id: 'series-5', label: 'Pink', className: 'text-series-5' },
];

const CATEGORY_COLORS: Record<ColumnCategory, string> = {
  backlog: 'text-faint',
  todo: 'text-muted',
  started: 'text-warning',
  review: 'text-accent',
  done: 'text-accent',
};

/** The column's colour: the one it was given, else its default column's, else its category's. */
export function statusColor(status: TaskStatus, colour?: string | null, category?: ColumnCategory): string {
  const given = colour ? COLUMN_COLOURS.find((c) => c.id === colour)?.className : undefined;
  if (given) return given;
  if (category !== undefined && !DEFAULT_IDS.has(status)) return CATEGORY_COLORS[category];
  return COLORS[status] ?? (status === 'todo' ? 'text-muted' : 'text-faint');
}
