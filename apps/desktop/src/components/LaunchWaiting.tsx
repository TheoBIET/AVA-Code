import { HourglassIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { formatDuration } from '@/lib/format';
import { MACHINE } from '@/lib/platform';
import { cancelLaunch, type LaunchWait, ordinal, startAnyway } from '@/lib/watchdog';

import { Button } from './ui';

/**
 * In a terminal or chat whose agent waits for the watchdog: why, its place in line, and the way out. It starts on its
 * own when the machine has room.
 */
export function LaunchWaiting({ wait }: { wait: LaunchWait }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const waited = Math.max(0, Math.round((now - wait.since) / 1000));
  return (
    <div className="absolute inset-0 z-20 grid place-items-center bg-panel p-6" role="status">
      <div className="flex max-w-sm animate-enter flex-col items-center gap-3 text-center">
        <span className="grid size-9 place-items-center rounded-full bg-warning/12 text-warning">
          <HourglassIcon className="size-4" />
        </span>
        <div className="flex flex-col gap-1">
          <p className="font-medium">Waiting for resources</p>
          <p className="text-[13px] text-muted">{wait.reason}.</p>
        </div>
        <p className="text-xs text-faint tabular-nums">
          {ordinal(wait.position)} in line · waiting {waited < 60 ? `${waited}s` : formatDuration(waited)}
        </p>
        <div className="flex gap-2 pt-1">
          <Button variant="ghost" onClick={() => cancelLaunch(wait.ticket)}>
            Cancel
          </Button>
          <Button onClick={() => startAnyway(wait.ticket)}>Start anyway</Button>
        </div>
        <p className="text-xs text-faint">The agent starts on its own when your {MACHINE} has room again.</p>
      </div>
    </div>
  );
}
