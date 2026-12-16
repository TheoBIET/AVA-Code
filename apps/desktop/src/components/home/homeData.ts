import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';

import type { Project, UsageReport } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { dailyTotals, doneDates, levelOf, streaks, weekOverWeek, XP_PER_TASK } from '@/lib/stats';

import type { AtWork, Need } from '../HomeView';
import { reducedMotion } from '../profile/ProfileWidgets';
import type { ProjectTab } from '../projectTabs';

/** What Home's own widgets read beyond the projects: the agents running now, what needs you, the agents' usage. */
export type HomeData = {
  user: string | null;
  /** `null` while the running agents are looked for. */
  atWork: AtWork[] | null;
  needs: Need[];
  usage: UsageReport | null;
  loadingIcons: ReadonlySet<string>;
  onOpen: (projectId: string, tab: ProjectTab) => void;
};

export const HomeContext = createContext<HomeData | null>(null);

/** Home's live data; `null` outside Home (a widget shared with the user's page draws from the projects alone). */
export const useHome = () => useContext(HomeContext);

/** settings.json: the daily goal, in minutes. */
export const GOAL_KEY = 'stats.dailyGoal';
export const GOALS = [60, 120, 180, 240, 300, 360, 480];

/** The daily goal, in seconds, as settings.json has it (4 h by default). */
export function useGoal(): number {
  const value = useSettingValue(GOAL_KEY);
  return (typeof value === 'number' && value > 0 ? value : 240) * 60;
}

/** Every number comes from AVA's own records: time counts while AVA is in front and you are not idle. */
export function useTimeStats(projects: Project[]) {
  return useMemo(() => {
    const totals = dailyTotals(projects);
    const done = projects.flatMap((p) => doneDates(p.tasks, p));
    const allSeconds = [...totals.values()].reduce((a, b) => a + b, 0);
    return {
      totals,
      streak: streaks(totals),
      done,
      level: levelOf(Math.floor(allSeconds / 60) + done.length * XP_PER_TASK),
      wow: weekOverWeek(totals),
    };
  }, [projects]);
}

/**
 * The projects' colours on Home's charts: the accent, then the four validated series, in the order of the project
 * list, so a project keeps its colour whatever the range shows; the sixth project on folds into "Other".
 */
const SERIES = [
  'var(--color-accent)',
  'var(--color-series-2)',
  'var(--color-series-3)',
  'var(--color-series-4)',
  'var(--color-series-5)',
];
export const OTHER_FILL = 'var(--color-faint)';

export function seriesOf(projects: Project[], id: string): string {
  return SERIES[projects.findIndex((p) => p.id === id)] ?? OTHER_FILL;
}

/**
 * A number that rolls up to its value on load, and from the old value to the new one after: 900 ms, easing out.
 * Under reduced motion it is the value at once.
 */
export function useRoll(target: number, ms = 900): number {
  const [value, setValue] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (reducedMotion()) return;
    const start = performance.now();
    const origin = from.current;
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const next = origin + (target - origin) * (1 - (1 - t) ** 4);
      from.current = next;
      setValue(next);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, ms]);
  return reducedMotion() ? target : value;
}
