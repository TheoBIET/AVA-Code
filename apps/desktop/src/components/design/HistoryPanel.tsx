import { useEffect, useState } from 'react';

import { api } from '@/lib/api';
import { relativeTime } from '@/lib/design/props';
import type { HistoryItem } from '@/lib/design/types';

/** The edits of the design, newest first: who made them, what, and when; undone ones greyed. */
export function HistoryPanel({ projectId, file, revision }: { projectId: string; file: string; revision: number }) {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let live = true;
    api.designHistory(projectId, file).then(
      (list) => {
        if (!live) return;
        setItems(list);
        setNow(Date.now());
      },
      () => live && setItems([]),
    );
    return () => {
      live = false;
    };
  }, [projectId, file, revision]);

  if (items === null) return null;
  if (items.length === 0) return <p className="p-3 text-[13px] text-muted">No edits yet.</p>;
  return (
    <ol aria-label="History" className="flex flex-col py-1">
      {[...items].reverse().map((item, i) => (
        <li
          key={`${item.at}-${i}`}
          className={`flex items-baseline gap-2 px-3 py-1.5 text-[13px] ${item.undone ? 'text-faint line-through' : ''}`}
        >
          <span className={`w-12 shrink-0 text-xs ${item.undone ? '' : 'text-muted'}`}>
            {item.author === 'you' ? 'You' : item.author}
          </span>
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          <span className="shrink-0 text-xs text-faint">{relativeTime(item.at, now)}</span>
        </li>
      ))}
    </ol>
  );
}
