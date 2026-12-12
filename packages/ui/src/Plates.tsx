import type { ReactNode } from 'react';

/** DESIGN.md › Materials: an opaque plate one step off the ground, its hairline drawn inside. */
export const PLATE = 'rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]';

/** A list on a plate: hairlines between the rows, the rows' hover kept inside the rounded corners. */
export const PLATE_ROWS = `${PLATE} flex flex-col overflow-hidden [&>*+*]:shadow-[0_-1px_0_var(--color-border)]`;

/** A row of a plate list: 44 px, its hover a tint. */
export const ROW = 'flex min-h-11 w-full items-center gap-3 px-3.5 py-2 text-left transition-colors duration-[120ms]';

/** A section's quiet head: its name in 13 px, a count, then whatever acts on it at the right. */
export function SectionHead({ title, count, children }: { title: ReactNode; count?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-2.5 ml-0.5 flex min-h-[22px] items-center gap-2">
      <h2 className="text-[13px] leading-[18px] font-semibold">{title}</h2>
      {count !== undefined && count !== null && <span className="num text-xs text-faint">{count}</span>}
      {children && <div className="ml-auto flex items-center gap-1">{children}</div>}
    </div>
  );
}

/**
 * A thin bar filling toward a goal: ink by default, the accent where it is the one thing to watch. `draw` fills it from
 * the left when its block is first seen (inside a `Reveal`).
 */
export function Meter({
  share,
  accent = false,
  draw = false,
  label,
}: {
  share: number;
  accent?: boolean;
  draw?: boolean;
  label: string;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-[3px] overflow-hidden rounded-full bg-border-strong"
    >
      <div
        className={`h-full rounded-full transition-[width] duration-700 ease-out ${draw ? 'draw-x' : ''} ${accent ? 'bg-accent' : 'bg-foreground/55'}`}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}
