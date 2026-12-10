import { useState } from 'react';

import type { Project, TimeDetail } from '@/lib/api';
import { baseName } from '@/lib/format';
import { hoursLabel } from '@/lib/stats';
import { localDay } from '@/lib/timeTracking';

import { Roll, useSeen } from './Motion';
import { PLATE } from './Plates';
import { LANGUAGE_COLORS } from './RepoOverview';

const DAYS = 7;
const shortDay = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
const longDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

/**
 * The time spent on the project in AVA: this week and today, a bar a day in the project's own colour, then where the
 * editing time went. The figures roll and the bars rise when the card is first seen; hovering a bar puts its day in
 * the place of today's.
 */
export function TimeCard({ project }: { project: Project }) {
  const [chart, seen] = useSeen<HTMLElement>();
  const [hover, setHover] = useState<number | null>(null);
  const time = project.time ?? {};
  const days = Array.from({ length: DAYS }, (_, i) => {
    const date = new Date();
    date.setDate(date.getDate() - (DAYS - 1 - i));
    date.setHours(12);
    return { day: localDay(date), date, seconds: time[localDay(date)] ?? 0 };
  });
  const today = days.at(-1)?.seconds ?? 0;
  const week = days.reduce((sum, d) => sum + d.seconds, 0);
  // The scale's top: a round number of hours above the busiest day.
  const top = Math.max(1, Math.ceil(Math.max(...days.map((d) => d.seconds)) / 3600)) * 3600;
  if (Object.keys(time).length === 0) return null;
  const pointed = hover === null ? null : days[hover];
  return (
    <section ref={chart} data-seen={seen || undefined} className={`${PLATE} flex flex-col px-4 py-3.5`}>
      <div className="mb-2.5 flex justify-between">
        <div className="flex flex-col">
          <span className="text-xs text-faint">This week</span>
          <Roll value={hoursLabel(week)} className="text-[20px] leading-[26px] font-semibold" />
        </div>
        <div className="flex flex-col items-end" aria-live="polite">
          <span className="text-xs text-faint">
            {pointed && hover !== DAYS - 1 ? shortDay.format(pointed.date) : 'Today'}
          </span>
          <Roll value={hoursLabel(pointed?.seconds ?? today)} className="text-[15px] leading-[26px] font-semibold" />
        </div>
      </div>
      <figure
        className="grid grid-cols-[auto_1fr] gap-x-2"
        aria-label="Time per day this week"
        onMouseLeave={() => setHover(null)}
      >
        <div className="num flex h-[78px] flex-col justify-between text-[10.5px] leading-none text-faint">
          <span>{top / 3600} h</span>
          <span>0 h</span>
        </div>
        <div className="relative flex h-[78px] items-end gap-2 border-t border-dashed border-border pb-px">
          <span aria-hidden className="absolute inset-x-0 bottom-0 border-t border-border" />
          {days.map((d, i) => (
            <span key={d.day} onMouseEnter={() => setHover(i)} className="flex h-full flex-1 items-end justify-center">
              <span
                title={`${longDay.format(d.date)}: ${hoursLabel(d.seconds)}`}
                className={`draw-y w-full max-w-[18px] rounded-t-[3px] ${
                  d.seconds > 0 ? 'bg-project' : 'bg-hover'
                } ${hover !== null && hover !== i ? 'opacity-45' : ''} ${hover === i ? 'brightness-110' : ''}`}
                style={{ height: `${Math.max(2, (d.seconds / top) * 100)}%`, '--draw-i': i }}
              />
            </span>
          ))}
        </div>
        <span />
        <div className="mt-1.5 flex gap-2 text-[10.5px] text-faint">
          {days.map((d, i) => (
            <span
              key={d.day}
              className={`flex-1 text-center transition-colors duration-[120ms] ${
                i === (hover ?? DAYS - 1) ? 'font-medium text-foreground' : ''
              }`}
            >
              {i === DAYS - 1 ? 'Today' : shortDay.format(d.date)}
            </span>
          ))}
        </div>
      </figure>
      <Breakdown detail={project.timeDetail ?? {}} days={days.map((d) => d.day)} />
    </section>
  );
}

type Kind = keyof TimeDetail;
const KINDS: { id: Kind; label: string }[] = [
  { id: 'languages', label: 'Languages' },
  { id: 'files', label: 'Files' },
  { id: 'branches', label: 'Branches' },
];
const SHOWN = 5;

/** Where the week's editing time went: the top languages, files or branches, each with its share. */
function Breakdown({ detail, days }: { detail: Record<string, TimeDetail>; days: string[] }) {
  const [kind, setKind] = useState<Kind>('languages');
  const totals = new Map<string, number>();
  for (const day of days)
    for (const [name, seconds] of Object.entries(detail[day]?.[kind] ?? {}))
      totals.set(name, (totals.get(name) ?? 0) + seconds);
  const hasAny = days.some((day) => Object.keys(detail[day]?.languages ?? {}).length > 0);
  if (!hasAny) return null;
  const sorted = [...totals].sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, SHOWN);
  const rest = sorted.slice(SHOWN).reduce((sum, [, seconds]) => sum + seconds, 0);
  const most = top[0]?.[1] ?? 1;
  const rows = rest > 0 ? [...top, [`${sorted.length - SHOWN} more`, rest] as const] : top;
  return (
    <div className="mt-3.5 flex flex-col gap-2 border-t border-border pt-3 text-xs">
      <div role="tablist" aria-label="Break the editing time down by" className="-ml-1 flex items-center gap-px">
        {KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            role="tab"
            aria-selected={kind === k.id}
            onClick={() => setKind(k.id)}
            className={`h-5 rounded-chip px-1 transition-colors duration-[120ms] ${
              kind === k.id ? 'text-foreground' : 'text-faint hover:text-muted'
            }`}
          >
            {k.label}
          </button>
        ))}
        <span className="ml-auto text-faint">in the editor</span>
      </div>
      {rows.length === 0 ? (
        <p className="text-muted">No branch was seen this week.</p>
      ) : (
        <ul className="flex flex-col gap-[7px]">
          {rows.map(([name, seconds], i) => {
            const extra = i === top.length;
            return (
              <li key={name} className="grid grid-cols-[96px_1fr_52px] items-center gap-2.5">
                <span className={`flex min-w-0 items-center gap-[7px] ${extra ? 'text-muted' : ''}`} title={name}>
                  {kind === 'languages' && (
                    <span
                      className="size-[7px] shrink-0 rounded-full"
                      style={{
                        background: extra ? 'var(--color-faint)' : (LANGUAGE_COLORS[name] ?? 'var(--color-faint)'),
                      }}
                    />
                  )}
                  <span className="truncate">{kind === 'files' && !extra ? baseName(name) : name}</span>
                </span>
                <span className="h-1 overflow-hidden rounded-full bg-hover">
                  <span
                    className="draw-x block h-full rounded-full bg-muted/60"
                    style={{ width: `${Math.max(2, (seconds / most) * 100)}%`, '--draw-i': i }}
                  />
                </span>
                <span className="num text-right text-faint">{hoursLabel(seconds)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
