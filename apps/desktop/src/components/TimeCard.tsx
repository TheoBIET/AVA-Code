import type { Project } from '@/lib/api';
import { localDay } from '@/lib/timeTracking';

import { Card } from './RepoOverview';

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
    </Card>
  );
}
