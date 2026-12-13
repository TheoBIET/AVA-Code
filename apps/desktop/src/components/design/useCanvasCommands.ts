import { useRef } from 'react';

import { type CommandId, useCommand } from '@/lib/commands';
import { copyItems, pasteItems, readItems } from '@/lib/design/clipboard';
import type { RunEdit } from '@/lib/design/editQueue';
import type { Point } from '@/lib/design/geometry';
import {
  copyChanges,
  deleteChanges,
  duplicateOffset,
  itemsLabel,
  moveChanges,
  selectAllIds,
} from '@/lib/design/selection';
import type { Page } from '@/lib/design/types';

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

export type CanvasCommandsOptions = {
  /** The view is on screen (its commands act only then). */
  visible: boolean;
  page: Page | undefined;
  selected: string[];
  select: (ids: string[]) => void;
  /** Keeps an edit, built from the newest canvas once the edits before it are kept. */
  run: RunEdit;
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
 * batch, so one undo step, built from the newest canvas: two nudges in a row move 2 px, even before the first shows.
 */
export function useCanvasCommands(o: CanvasCommandsOptions) {
  const latest = useRef(o);
  latest.current = o;

  const paste = async (inPlace: boolean) => {
    let text = lastCopy;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Not allowed to read it back: the last copy made here.
    }
    const { run, select, newId, onPasteOther } = latest.current;
    if (text === null) return;
    const copied = readItems(text);
    if (!copied) {
      onPasteOther?.(text);
      return;
    }
    let pasted: string[] = [];
    const done = await run(`Paste ${itemsLabel(copied.page, copied.ids)}`, (page) => {
      const out = pasteItems(page, copied, inPlace, newId);
      pasted = out.ids;
      return out.changes;
    });
    if (done) select(pasted);
  };

  useCommand(EDIT_COMMANDS, (id) => {
    const { visible, page, selected, select, run, newId } = latest.current;
    if (!visible) return;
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
    const ids = selected;
    const label = itemsLabel(page, ids);
    const by = NUDGES.get(id);
    if (by) {
      const moves = Object.fromEntries(ids.map((i) => [i, by]));
      void run(`Move ${label}`, (p, picks) => moveChanges(p, picks, moves));
    } else if (id === 'design.copy') {
      const text = copyItems(page, ids);
      lastCopy = text;
      navigator.clipboard.writeText(text).catch(() => {});
    } else if (id === 'design.duplicate') {
      let copies: string[] = [];
      void run(`Duplicate ${label}`, (p) => {
        const copy = copyChanges(p, ids, duplicateOffset(p, ids), newId);
        copies = copy.ids;
        return copy.changes;
      }).then((done) => {
        if (done) select(copies);
      });
    } else if (id === 'design.delete') {
      void run(`Delete ${label}`, (p) => deleteChanges(p, ids)).then((done) => {
        if (done) select([]);
      });
    }
  });
}
