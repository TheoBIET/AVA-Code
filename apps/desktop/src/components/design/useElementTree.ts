import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { type OpenElements, revealElement, toggleElement, toggleFrame } from '@/lib/design/elementTree';
import type { FrameMessage, TreeRow } from '@/lib/design/protocol';

import { liveFrame, useLiveFrames } from './useFrameBridge';

/** A page's elements as its agent last told them. */
export type ElementTree = { rows: TreeRow[]; cut: boolean };

/** Frames opened in the layers that keep their page live out of view. */
const KEPT = 3;

/**
 * The elements of the frames opened in the layers panel: which are open, and each page's rows, which its frame agent
 * tells and tells again as the page changes (`tree`). The last frames opened (`kept`) stay live.
 */
export function useElementTree(root: string) {
  const [open, setOpen] = useState<OpenElements>({});
  const [trees, setTrees] = useState<Record<string, ElementTree>>({});
  const openRef = useRef(open);
  openRef.current = open;

  // Told to every page as it comes live, and as what is open changes; a frame closed stops telling.
  const live = useLiveFrames();
  const told = useRef(new Set<string>());
  useEffect(() => {
    for (const id of told.current) if (!(id in open)) liveFrame(root, id)?.send({ type: 'tree', open: null });
    told.current = new Set(Object.keys(open));
    for (const [id, paths] of Object.entries(open)) liveFrame(root, id)?.send({ type: 'tree', open: paths });
  }, [open, live, root]);

  const onFrameMessage = useCallback(
    (frameId: string, message: FrameMessage) => {
      if (message.type === 'tree') {
        if (frameId in openRef.current)
          setTrees((t) => ({ ...t, [frameId]: { rows: message.rows, cut: message.cut } }));
      } else if (message.type === 'selected') {
        if (message.facts) setOpen((o) => revealElement(o, frameId, message.trail));
      } else if (message.type === 'ready') {
        // A page that says it again may be a new one, which knows nothing.
        const paths = openRef.current[frameId];
        if (paths) liveFrame(root, frameId)?.send({ type: 'tree', open: paths });
      }
    },
    [root],
  );

  const onFrame = useCallback((id: string) => {
    setOpen((o) => toggleFrame(o, id));
    setTrees((t) => Object.fromEntries(Object.entries(t).filter(([frame]) => frame !== id)));
  }, []);
  const onElement = useCallback((id: string, path: string) => setOpen((o) => toggleElement(o, id, path)), []);

  const shown = useMemo(
    () =>
      Object.fromEntries(Object.keys(open).map((id) => [id, trees[id] ?? null])) as Record<string, ElementTree | null>,
    [open, trees],
  );
  const kept = useMemo(() => Object.keys(open).slice(-KEPT), [open]);
  return { trees: shown, kept, onFrameMessage, onFrame, onElement };
}
