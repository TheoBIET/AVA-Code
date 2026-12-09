import { ArrowDownRight, ArrowUpRight, PawPrint } from 'lucide-react';
import { useMemo } from 'react';

import { companionMood, openCompanionSettings, petName, useCompanion, useInstalledPets } from '@/lib/pets';
import { useSessionStates } from '@/lib/sessionActivity';
import { dayBefore, hoursLabel } from '@/lib/stats';
import { localDay } from '@/lib/timeTracking';
import { useMemberStates } from '@/lib/workforce';

import { PetSprite } from './PetSprite';

const shortDate = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short' });
const shortDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const asDate = (day: string) => new Date(`${day}T12:00:00`);

/**
 * Home's companion panel: the pet, with the agents' mood, and the time spent with it, as WakaTime counts a project:
 * today, this week against the week before, a bar a day, since when, and the pets it keeps company the most.
 */
export function CompanionPanel() {
  const companion = useCompanion();
  const { pets } = useInstalledPets();
  const members = useMemberStates();
  const sessions = useSessionStates();
  const slug = companion?.pet ?? null;

  const stats = useMemo(() => {
    const time = companion?.time ?? {};
    const of = (day: string) => (slug ? (time[day]?.[slug] ?? 0) : 0);
    const days = Array.from({ length: 7 }, (_, i) => dayBefore(6 - i));
    const sum = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => of(dayBefore(from + i))).reduce((a, b) => a + b, 0);
    const totals = new Map<string, number>();
    let since: string | null = null;
    for (const [day, byPet] of Object.entries(time)) {
      for (const [pet, seconds] of Object.entries(byPet)) {
        totals.set(pet, (totals.get(pet) ?? 0) + seconds);
        if (pet === slug && seconds > 0 && (since === null || day < since)) since = day;
      }
    }
    return {
      days: days.map((day) => ({ day, seconds: of(day) })),
      today: of(localDay()),
      week: sum(0, 6),
      previous: sum(7, 13),
      all: slug ? (totals.get(slug) ?? 0) : 0,
      since,
      top: [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3),
    };
  }, [companion, slug]);

  if (companion === null) return null;
  const name = slug ? petName(pets, slug) : '';
  const change = stats.previous > 0 ? Math.round(((stats.week - stats.previous) / stats.previous) * 100) : null;
  const most = Math.max(1, ...stats.days.map((d) => d.seconds));

  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-panel p-5">
      <header className="flex min-h-7 items-center justify-between gap-3">
        <h2 className="text-[13px] font-medium">Companion</h2>
        {slug && (
          <button type="button" onClick={openCompanionSettings} className="text-xs text-muted hover:text-foreground">
            Change
          </button>
        )}
      </header>
      {!slug ? (
        <button
          type="button"
          onClick={openCompanionSettings}
          className="flex items-center gap-2 text-left text-muted hover:text-foreground"
        >
          <PawPrint className="size-4" />
          Pick a companion in Settings › Companion
        </button>
      ) : (
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <div className="flex w-24 flex-col items-center gap-1">
            <PetSprite slug={slug} name={name} size={72} anim={companionMood(members, sessions)} />
            <span className="font-medium">{name}</span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-xl font-semibold tracking-[-0.02em] tabular-nums">{hoursLabel(stats.today)}</span>
            <span className="text-xs text-muted">today</span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-xl font-semibold tracking-[-0.02em] tabular-nums">{hoursLabel(stats.week)}</span>
            <span className="flex items-center gap-1 text-xs text-muted">
              this week
              {change !== null && (
                <>
                  {change >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
                  <span className="tabular-nums">{Math.abs(change)}%</span>
                </>
              )}
            </span>
          </div>
          <div className="flex h-10 items-end gap-[3px]" role="img" aria-label="Time together per day this week">
            {stats.days.map(({ day, seconds }) => (
              <span
                key={day}
                title={`${shortDay.format(asDate(day))}: ${hoursLabel(seconds)}`}
                className={`w-2 rounded-t-[3px] ${seconds > 0 ? 'bg-accent' : 'bg-hover'} ${day === localDay() ? '' : 'opacity-80'}`}
                style={{ height: `${Math.max(10, (seconds / most) * 100)}%` }}
              />
            ))}
          </div>
        </div>
      )}
      {slug && (
        <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-xs text-muted">
          <span>
            {stats.since
              ? `Together since ${shortDate.format(asDate(stats.since))} · ${hoursLabel(stats.all)}`
              : 'Together from today'}
          </span>
          {stats.top.length > 1 && (
            <span className="tabular-nums">
              Most time with{' '}
              {stats.top.map(([pet, seconds], i) => (
                <span key={pet}>
                  {i > 0 && ' · '}
                  {petName(pets, pet)} {hoursLabel(seconds)}
                </span>
              ))}
            </span>
          )}
        </footer>
      )}
    </section>
  );
}
