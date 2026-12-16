import { listen } from '@tauri-apps/api/event';
import { useEffect, useState } from 'react';

import { api, type SessionSubagents, type SubagentCount } from './api';
import { native } from './native';

/**
 * The subagents a session's agent launched (subagents.rs): read from its transcript, followed live. Natively the
 * backend watches the agents' folders and says when a session's changed (`subagents-changed`); the preview asks again
 * every few seconds.
 */

/** Calls `handler` when the subagents of `folder` (any folder: null) may have changed. */
function onChanged(handler: (folder: string | null) => void): () => void {
  if (!native) {
    const timer = window.setInterval(() => handler(null), 4000);
    return () => window.clearInterval(timer);
  }
  let stop = () => {};
  let gone = false;
  void listen<{ folder: string }>('subagents-changed', (e) => handler(e.payload.folder)).then((unlisten) => {
    if (gone) unlisten();
    else stop = unlisten;
  });
  return () => {
    gone = true;
    stop();
  };
}

/** The subagents of the newest conversation in `folder`, kept up to date while shown. */
export function useSubagents(folder: string | null): SessionSubagents | null {
  const [found, setFound] = useState<SessionSubagents | null>(null);
  useEffect(() => {
    if (!folder) {
      setFound(null);
      return;
    }
    let cancelled = false;
    let asked = 0;
    const load = () => {
      const ask = ++asked;
      api.sessionSubagents(folder).then(
        (next) => {
          if (!cancelled && ask === asked) setFound(next);
        },
        () => {},
      );
    };
    load();
    void api.watchSubagents(folder).catch(() => {});
    // Changes come in bursts while an agent writes: read once they settle a little.
    let timer = 0;
    const stop = onChanged((changed) => {
      if (changed !== null && changed !== folder) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 250);
    });
    // A subagent that goes silent turns stopped after a while, with no file changing.
    const slow = window.setInterval(load, 60_000);
    return () => {
      cancelled = true;
      stop();
      window.clearTimeout(timer);
      window.clearInterval(slow);
      void api.unwatchSubagents(folder).catch(() => {});
    };
  }, [folder]);
  return found;
}

/** How many subagents each folder's conversation launched and how many run, by folder: for the sidebar's rows. */
export function useSubagentCounts(folders: string[]): Map<string, SubagentCount> {
  const [counts, setCounts] = useState<Map<string, SubagentCount>>(new Map());
  const key = folders.join('\n');
  useEffect(() => {
    const list = key ? key.split('\n') : [];
    if (!list.length) {
      setCounts(new Map());
      return;
    }
    let cancelled = false;
    const load = () =>
      api.subagentCounts(list).then(
        (found) => {
          if (!cancelled) setCounts(new Map(found.filter((c) => c.total > 0).map((c) => [c.folder, c])));
        },
        () => {},
      );
    void load();
    for (const folder of list) void api.watchSubagents(folder).catch(() => {});
    let timer = 0;
    const stop = onChanged((changed) => {
      if (changed !== null && !list.includes(changed)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(), 1500);
    });
    const slow = window.setInterval(() => void load(), 60_000);
    return () => {
      cancelled = true;
      stop();
      window.clearTimeout(timer);
      window.clearInterval(slow);
      for (const folder of list) void api.unwatchSubagents(folder).catch(() => {});
    };
  }, [key]);
  return counts;
}
