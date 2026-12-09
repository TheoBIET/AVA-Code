import type { TaskStatus } from '@/lib/api';

/** Todo: an empty ring. In progress: a half-filled ring. Done: a filled disc with a check. */
export function StatusIcon({ status, className = '' }: { status: TaskStatus; className?: string }) {
  return (
    <svg viewBox="0 0 14 14" aria-hidden="true" className={`size-3.5 shrink-0 ${className}`}>
      {status === 'done' ? (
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
      ) : (
        <>
          <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {status === 'inProgress' && <path d="M7 3.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" />}
        </>
      )}
    </svg>
  );
}

export function statusColor(status: TaskStatus): string {
  return status === 'inProgress' ? 'text-foreground' : 'text-muted';
}
