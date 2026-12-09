import type { TaskPriority } from '@/lib/api';

/** As in Linear: bars filled by priority, and a filled square with an exclamation mark for urgent. */
export function PriorityIcon({ priority, className = '' }: { priority: TaskPriority | null; className?: string }) {
  if (priority === 'urgent') {
    return (
      <svg viewBox="0 0 14 14" aria-hidden="true" className={`size-3.5 shrink-0 text-warning ${className}`}>
        <rect x="1" y="1" width="12" height="12" rx="3" fill="currentColor" />
        <path d="M7 3.8v3.8M7 9.6v.4" stroke="var(--color-panel)" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  const level = priority === null ? 0 : { high: 3, medium: 2, low: 1 }[priority];
  return (
    <svg viewBox="0 0 14 14" aria-hidden="true" className={`size-3.5 shrink-0 ${className}`}>
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={1.5 + i * 4}
          y={9 - i * 3}
          width="3"
          height={4 + i * 3}
          rx="1"
          fill="currentColor"
          opacity={priority !== null && i < level ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}
