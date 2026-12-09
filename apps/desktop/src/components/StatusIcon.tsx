import type { TaskStatus } from '@/lib/api';

/** How far along each started status is: the share of the ring filled. */
const FILL: Partial<Record<TaskStatus, number>> = {
  inProgress: 0.25,
  inTesting: 0.5,
  inReview: 0.75,
  waitingForMerge: 0.9,
};

/** Backlog dashed, draft dotted. */
const DASHES: Partial<Record<TaskStatus, string>> = { backlog: '2.2 1.6', draft: '0.1 2.4' };

/** A pie slice from the top, clockwise, in the ring's middle. */
function slice(share: number): string {
  const angle = share * 2 * Math.PI;
  const x = 7 + 3.5 * Math.sin(angle);
  const y = 7 - 3.5 * Math.cos(angle);
  return `M7 7V3.5A3.5 3.5 0 ${share > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}z`;
}

/**
 * As in Linear. Backlog: a dashed ring. Draft: a dotted ring. Todo: an empty ring. Started: a ring that fills as the
 * work moves on. Done: a filled disc with a check.
 */
export function StatusIcon({ status, className = '' }: { status: TaskStatus; className?: string }) {
  const fill = FILL[status];
  return (
    <svg viewBox="0 0 14 14" aria-hidden="true" className={`size-3.5 shrink-0 ${className}`}>
      {status === 'done' && (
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
      {status !== 'done' && (
        <circle
          cx="7"
          cy="7"
          r="5.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray={DASHES[status]}
          strokeLinecap={status === 'draft' ? 'round' : undefined}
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

export function statusColor(status: TaskStatus): string {
  return COLORS[status] ?? (status === 'todo' ? 'text-muted' : 'text-faint');
}
