/*
 * The canvas's right-click menu, as a list of entries for what was right-clicked: the empty canvas, one item or
 * several. `components/design/CanvasMenu.tsx` gives each its label, icon and key. Pure, no DOM.
 */
import { movingIds } from './selection';
import type { Page } from './types';

export type MenuEntry =
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'rename'
  | 'delete'
  | 'bringToFront'
  | 'sendToBack'
  | 'selectAll'
  | 'commentHere'
  | 'capturePng'
  | 'openInBrowser'
  | 'separator';

/**
 * The entries for a right click on `ids` (the selection it made): Paste and Select all on the empty canvas; otherwise
 * Copy, Paste, Duplicate, on one frame Comment here, Capture PNG and Open in the browser, Rename (one item only), Bring to front and Send to back (when frames or images would move),
 * and Delete last.
 */
export function menuEntries(page: Page, ids: string[]): MenuEntry[] {
  if (ids.length === 0) return ['paste', 'selectAll'];
  const stacked = new Set([...page.frames, ...page.images].map((i) => i.id));
  const stacks = movingIds(page, ids).some((id) => stacked.has(id));
  const frame = ids.length === 1 && page.frames.some((f) => f.id === ids[0]);
  return [
    'copy',
    'paste',
    'duplicate',
    'separator',
    ...(frame ? (['commentHere', 'capturePng', 'openInBrowser', 'separator'] as const) : []),
    ...(ids.length === 1 ? (['rename', 'separator'] as const) : []),
    ...(stacks ? (['bringToFront', 'sendToBack', 'separator'] as const) : []),
    'delete',
  ];
}
