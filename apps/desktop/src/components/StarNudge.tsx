import { StarIcon, XIcon } from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useEffect, useState } from 'react';

import type { Project } from '@/lib/api';
import { setSetting, useUserSettingValue } from '@/lib/appearance';
import { onAgentFinished } from '@/lib/sessionActivity';

import { GitHubMark } from './GitHubMark';
import { Button, IconButton } from './ui';

/** In settings.json: `"starred"` once the repository was opened to star it, or the time (ms) to wait until. */
export const STAR_NUDGE_KEY = 'nudges.githubStar';
const REPOSITORY = 'https://github.com/TheoBIET/AVA-Code';
const DAYS_OF_USE = 3;
const LATER = 21 * 24 * 60 * 60 * 1000;

/** The days AVA was used on, from the time it counts per project. */
function daysOfUse(projects: Project[]): number {
  return new Set(projects.flatMap((p) => Object.keys(p.time ?? {}))).size;
}

/**
 * A small card above the status bar, as Orca's, rarely: once AVA was used three days or more and an agent just
 * finished a turn, it says AVA Code is open source and a GitHub star helps others find it. Later, or the close
 * button, waits three weeks; once starred it never comes back.
 */
export function StarNudge({ projects }: { projects: Project[] }) {
  const state = useUserSettingValue(STAR_NUDGE_KEY);
  const [shown, setShown] = useState(false);
  const due = state !== 'starred' && (typeof state !== 'number' || Date.now() >= state);
  const used = daysOfUse(projects) >= DAYS_OF_USE;

  useEffect(() => {
    if (!due || !used) return undefined;
    return onAgentFinished(() => setShown(true));
  }, [due, used]);

  if (!shown || !due) return null;

  const later = () => {
    setShown(false);
    void setSetting(STAR_NUDGE_KEY, Date.now() + LATER);
  };
  const star = () => {
    setShown(false);
    void setSetting(STAR_NUDGE_KEY, 'starred');
    void openUrl(REPOSITORY);
  };

  return (
    <aside
      data-covers-browser
      aria-label="Star AVA Code on GitHub"
      className="fixed right-4 bottom-10 z-50 flex w-80 animate-pop flex-col gap-2.5 rounded-lg border border-border-strong bg-panel p-3 text-[13px] shadow-[0_4px_16px_rgb(0_0_0/0.18)]"
      onKeyDown={(e) => e.key === 'Escape' && later()}
    >
      <div className="flex items-start gap-2.5">
        <StarIcon className="mt-0.5 size-4 shrink-0 text-warning" variant="duotone" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="leading-5 font-medium">Enjoying AVA Code?</span>
          <span className="text-xs leading-[18px] text-muted">
            It is open source. A star on GitHub helps other developers find it.
          </span>
        </div>
        <IconButton label="Close" size="sm" className="-mt-1 -mr-1" onClick={later}>
          <XIcon className="size-3.5" />
        </IconButton>
      </div>
      <div className="flex gap-2 pl-[26px]">
        <Button variant="primary" className="flex-1" onClick={star}>
          <GitHubMark className="size-3.5" /> Star on GitHub
        </Button>
        <Button onClick={later}>Later</Button>
      </div>
    </aside>
  );
}
