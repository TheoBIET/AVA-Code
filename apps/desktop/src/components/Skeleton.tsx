import type { CSSProperties } from 'react';

/** A block in the shape of what loads, with a faint light passing over it. */
export function Skeleton({ className = '', style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden className={`skeleton ${className}`} style={style} />;
}

/**
 * Rows in the shape of a list that loads: an icon, a title and a line under it. `framed` draws the list's border, as
 * the lists AVA shows in cards.
 */
export function SkeletonList({
  rows = 3,
  label,
  framed = false,
  icon = true,
  dense = false,
}: {
  rows?: number;
  label: string;
  framed?: boolean;
  icon?: boolean;
  dense?: boolean;
}) {
  return (
    <ul
      aria-busy="true"
      aria-label={label}
      className={framed ? 'divide-y divide-border overflow-hidden rounded-lg border border-border' : 'flex flex-col'}
    >
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className={`flex items-center gap-3 ${dense ? 'px-3 py-2' : 'px-4 py-3'}`}>
          {icon && <Skeleton className={dense ? 'size-4 rounded' : 'size-7 rounded-lg'} />}
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-2.5" style={{ width: `${55 - ((i * 13) % 25)}%` }} />
            {!dense && <Skeleton className="h-2 opacity-70" style={{ width: `${35 + ((i * 17) % 30)}%` }} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Lines of code that load: indented runs of varying length, as a file looks before it opens. */
export function SkeletonCode({ label, lines = 14 }: { label: string; lines?: number }) {
  return (
    <div aria-busy="true" aria-label={label} className="flex flex-col gap-2.5 px-4 py-3">
      {Array.from({ length: lines }, (_, i) => {
        const indent = [0, 1, 2, 2, 1, 2, 3, 2, 1, 0][i % 10] ?? 0;
        return (
          <Skeleton
            key={i}
            className="h-2.5"
            style={{ marginLeft: `${indent * 1.25}rem`, width: `${18 + ((i * 29) % 45)}%` }}
          />
        );
      })}
    </div>
  );
}
