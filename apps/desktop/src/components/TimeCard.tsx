import { useState } from 'react';

import type { Project, TimeDetail } from '@/lib/api';
import { baseName } from '@/lib/format';
import { localDay } from '@/lib/timeTracking';

import { Card } from './RepoOverview';
import { Tabs } from './Tabs';

const DAYS = 14;

function hours(seconds: number): string {
  if (seconds < 60) return '0 min';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
}

/** The time spent on the project in AVA: today, the last seven days, and a bar per day over two weeks. */
export function TimeCard({ project }: { project: Project }) {
  const time = project.time ?? {};
  const days = Array.from({ length: DAYS }, (_, i) => {
    const date = new Date();
    date.setDate(date.getDate() - (DAYS - 1 - i));
    const day = localDay(date);
    return { day, seconds: time[day] ?? 0 };
  });
  const today = days.at(-1)?.seconds ?? 0;
  const week = days.slice(-7).reduce((sum, d) => sum + d.seconds, 0);
  const most = Math.max(...days.map((d) => d.seconds), 1);
  if (Object.keys(time).length === 0) return null;
  return (
    <Card title="Your time" aside={`${hours(week)} this week`}>
      <div className="flex items-baseline gap-2">
        <span className="text-xl font-medium tabular-nums">{hours(today)}</span>
        <span className="text-xs text-muted">today</span>
      </div>
      <div className="flex h-10 items-end gap-[3px]" role="img" aria-label={`Time per day over the last ${DAYS} days`}>
        {days.map((d) => (
          <span
            key={d.day}
            title={`${d.day}: ${hours(d.seconds)}`}
            className={`flex-1 rounded-sm ${d.seconds > 0 ? 'bg-accent' : 'bg-hover'}`}
            style={{ height: `${Math.max(8, (d.seconds / most) * 100)}%` }}
          />
        ))}
      </div>
      <Breakdown detail={project.timeDetail ?? {}} days={days.slice(-7).map((d) => d.day)} />
    </Card>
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
  const all = sorted.reduce((sum, [, seconds]) => sum + seconds, 0) || 1;
  const rows = rest > 0 ? [...top, [`${sorted.length - SHOWN} more`, rest] as const] : top;
  return (
    <div className="flex flex-col gap-2.5 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted">In the editor this week</span>
        <Tabs label="Break the time down by" value={kind} options={KINDS} onChange={setKind} />
      </div>
      {rows.length === 0 ? (
        <p className="text-xs text-muted">No branch was seen this week.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {rows.map(([name, seconds], i) => (
            <li key={name} className="grid grid-cols-[minmax(0,9rem)_1fr_3.5rem] items-center gap-3 text-xs">
              <span className={`truncate ${i === top.length ? 'text-muted' : ''}`} title={name}>
                {kind === 'files' && i < top.length ? baseName(name) : name}
              </span>
              <span className="h-1.5 overflow-hidden rounded-full bg-hover">
                <span
                  className={`block h-full rounded-full ${i === top.length ? 'bg-faint' : 'bg-accent'}`}
                  style={{ width: `${Math.max(2, (seconds / all) * 100)}%` }}
                />
              </span>
              <span className="text-right text-muted tabular-nums">{hours(seconds)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
