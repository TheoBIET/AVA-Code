import { useState } from 'react';

import type { UsageReport } from '@/lib/api';
import { formatCost } from '@/lib/format';

const SERIES = [
  { key: 'claude', label: 'Claude Code', color: 'bg-series-claude' },
  { key: 'codex', label: 'Codex', color: 'bg-series-codex' },
] as const;

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const dayLabel = (date: string) => day.format(new Date(`${date}T12:00:00`));

/** Estimated cost per day, Claude Code and Codex stacked. Hover a day for its numbers. */
export function UsageChart({ days }: { days: UsageReport['days'] }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const max = niceMax(Math.max(...days.map((d) => d.claude + d.codex), 0));
  const average = days.length > 0 ? days.reduce((sum, d) => sum + d.claude + d.codex, 0) / days.length : 0;
  const point = hovered === null ? null : days[hovered];

  return (
    <figure className="relative flex flex-col gap-3">
      <figcaption className="flex items-center gap-4 text-xs text-muted">
        <span className="font-medium text-foreground">Estimated cost per day</span>
        {SERIES.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span className={`size-2 rounded-[2px] ${s.color}`} />
            {s.label}
          </span>
        ))}
      </figcaption>

      <div className="relative flex h-44 gap-2">
        {/* A recessive scale: three gridlines, labelled. */}
        <div className="flex w-12 shrink-0 flex-col justify-between text-right text-[11px] text-muted tabular-nums">
          <span className="-translate-y-1/2">{formatCost(max)}</span>
          <span>{formatCost(max / 2)}</span>
          <span className="translate-y-1/2">$0</span>
        </div>
        <div className="relative flex-1">
          <div className="absolute inset-0 flex flex-col justify-between" aria-hidden="true">
            <div className="border-t border-dashed border-border" />
            <div className="border-t border-dashed border-border" />
            <div className="border-t border-border-strong" />
          </div>
          {max > 0 && average > 0 && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 z-[1] border-t border-dashed border-foreground/40"
              style={{ bottom: `${(average / max) * 100}%` }}
            >
              <span className="absolute right-0 bottom-0.5 rounded bg-panel/80 px-1 text-[11px] text-muted tabular-nums">
                avg {formatCost(average)}
              </span>
            </div>
          )}
          <div
            className="absolute inset-0 flex items-end gap-[2px]"
            role="img"
            aria-label="Estimated cost per day; the table below lists the totals"
            onMouseLeave={() => setHovered(null)}
          >
            {days.map((d, i) => (
              <div
                key={d.date}
                onMouseEnter={() => setHovered(i)}
                className={`flex h-full min-w-0 flex-1 flex-col-reverse gap-[2px] rounded-sm ${hovered === i ? 'bg-hover' : ''}`}
              >
                {SERIES.map((s) => {
                  const value = d[s.key];
                  if (value <= 0 || max === 0) return null;
                  return (
                    <div
                      key={s.key}
                      className={`w-full shrink-0 last:rounded-t-[4px] ${s.color}`}
                      style={{ height: `max(1px, calc(${(value / max) * 100}% - 2px))` }}
                    />
                  );
                })}
              </div>
            ))}
          </div>
          {point && hovered !== null && (
            <div
              className="pointer-events-none absolute top-1 z-10 flex min-w-36 flex-col gap-1 rounded-md border border-border-strong bg-panel px-2.5 py-2 text-xs shadow-[0_4px_16px_rgb(0_0_0/0.18)]"
              style={{
                left: `${((hovered + 0.5) / days.length) * 100}%`,
                transform: `translateX(${hovered > days.length / 2 ? 'calc(-100% - 8px)' : '8px'})`,
              }}
            >
              <span className="font-medium">{dayLabel(point.date)}</span>
              {SERIES.map((s) => (
                <span key={s.key} className="flex items-center gap-1.5 text-muted">
                  <span className={`size-2 rounded-[2px] ${s.color}`} />
                  {s.label}
                  <span className="ml-auto pl-3 text-foreground tabular-nums">{formatCost(point[s.key])}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex justify-between pl-14 text-[11px] text-muted">
        <span>{days[0] && dayLabel(days[0].date)}</span>
        <span>{days.length > 0 && dayLabel(days[days.length - 1]?.date ?? '')}</span>
      </div>

      <table className="sr-only">
        <caption>Estimated cost per day</caption>
        <thead>
          <tr>
            <th>Day</th>
            <th>Claude Code</th>
            <th>Codex</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.date}>
              <td>{d.date}</td>
              <td>{formatCost(d.claude)}</td>
              <td>{formatCost(d.codex)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** A round top for the scale: 1, 2 or 5 times a power of ten. */
function niceMax(value: number): number {
  if (value <= 0) return 0;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 5, 10].find((m) => m * power >= value) ?? 10;
  return step * power;
}
