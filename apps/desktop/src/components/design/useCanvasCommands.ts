import { useRef } from 'react';

import { type CommandId, useCommand } from '@/lib/commands';
import { copyItems, pasteItems, readItems } from '@/lib/design/clipboard';
import type { Point } from '@/lib/design/geometry';
import {
  copyChanges,
  deleteChanges,
  duplicateOffset,
  itemsLabel,
  moveChanges,
  selectAllIds,
} from '@/lib/design/selection';
import type { Change, Page } from '@/lib/design/types';

const NUDGES = new Map<CommandId, Point>([
  ['design.nudgeLeft', { x: -1, y: 0 }],
  ['design.nudgeRight', { x: 1, y: 0 }],
  ['design.nudgeUp', { x: 0, y: -1 }],
  ['design.nudgeDown', { x: 0, y: 1 }],
  ['design.nudgeLeftBig', { x: -10, y: 0 }],
  ['design.nudgeRightBig', { x: 10, y: 0 }],
  ['design.nudgeUpBig', { x: 0, y: -10 }],
  ['design.nudgeDownBig', { x: 0, y: 10 }],
]);

export const EDIT_COMMANDS: CommandId[] = [
  'design.undo',
  'design.redo',
  'design.copy',
  'design.paste',
  'design.pasteInPlace',
  'design.duplicate',
  'design.delete',
  'design.selectAll',
  'design.shortcuts',
  ...NUDGES.keys(),
];

/** The last copy, for when the system clipboard cannot be read back (a browser that asks first). */
let lastCopy: string | null = null;

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export type CanvasCommandsOptions = {
  /** The view is on screen (its commands act only then). */
  visible: boolean;
  page: Page | undefined;
  picks: Record<string, string>;
  selected: string[];
  select: (ids: string[]) => void;
  apply: (label: string, changes: Change[]) => Promise<boolean>;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  newId: () => string;
  onShortcuts: () => void;
  /** Clipboard text that is not a copy of canvas items: Task 12 places an image or a link from it. */
  onPasteOther?: (text: string) => void;
};

/**
 * The canvas's editing keys: undo and redo, copy and paste (through the system clipboard, so a copy pastes into
 * another session's canvas), duplicate, delete, select all, the arrows' nudges and the shortcut sheet. Each is one
 * batch, so one undo step; nudges pressed while one is being kept add up into the next.
 */
export function useCanvasCommands(o: CanvasCommandsOptions) {
  const latest = useRef(o);
  latest.current = o;
  const nudge = useRef<{ busy: boolean; queued: Point }>({ busy: false, queued: { x: 0, y: 0 } });

  const runNudges = async () => {
    const n = nudge.current;
    if (n.busy) return;
    n.busy = true;
    try {
      while (n.queued.x !== 0 || n.queued.y !== 0) {
        const by = n.queued;
        n.queued = { x: 0, y: 0 };
        const { page, picks, selected, apply } = latest.current;
        if (!page || selected.length === 0) break;
        const moves = Object.fromEntries(selected.map((id) => [id, by]));
        await apply(`Move ${itemsLabel(page, selected)}`, moveChanges(page, picks, moves));
        // The canvas shows the change before the next nudge reads it.
        await nextFrame();
      }
    } finally {
      n.queued = { x: 0, y: 0 };
      n.busy = false;
    }
  };

  const paste = async (inPlace: boolean) => {
    let text = lastCopy;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Not allowed to read it back: the last copy made here.
    }
    const { page, apply, select, newId, onPasteOther } = latest.current;
    if (!page || text === null) return;
    const copied = readItems(text);
    if (!copied) {
      onPasteOther?.(text);
      return;
    }
    const pasted = pasteItems(page, copied, inPlace, newId);
    if (pasted.changes.length === 0) return;
    if (await apply(`Paste ${itemsLabel(copied.page, copied.ids)}`, pasted.changes)) select(pasted.ids);
  };

  useCommand(EDIT_COMMANDS, (id) => {
    const { visible, page, selected, select, apply, newId } = latest.current;
    if (!visible) return;
    const by = NUDGES.get(id);
    if (by) {
      if (selected.length === 0) return;
      const n = nudge.current;
      n.queued = { x: n.queued.x + by.x, y: n.queued.y + by.y };
      void runNudges();
      return;
    }
    switch (id) {
      case 'design.undo':
        if (latest.current.canUndo) latest.current.undo();
        return;
      case 'design.redo':
        if (latest.current.canRedo) latest.current.redo();
        return;
      case 'design.shortcuts':
        latest.current.onShortcuts();
        return;
      case 'design.paste':
      case 'design.pasteInPlace':
        void paste(id === 'design.pasteInPlace');
        return;
      default:
        break;
    }
    if (!page) return;
    if (id === 'design.selectAll') {
      select(selectAllIds(page));
      return;
    }
    if (selected.length === 0) return;
    const label = itemsLabel(page, selected);
    if (id === 'design.copy') {
      const text = copyItems(page, selected);
      lastCopy = text;
      navigator.clipboard.writeText(text).catch(() => {});
    } else if (id === 'design.duplicate') {
      const copy = copyChanges(page, selected, duplicateOffset(page, selected), newId);
      void apply(`Duplicate ${label}`, copy.changes).then((ok) => ok && select(copy.ids));
    } else if (id === 'design.delete') {
      void apply(`Delete ${label}`, deleteChanges(page, selected)).then((ok) => ok && select([]));
    }
  });
}
