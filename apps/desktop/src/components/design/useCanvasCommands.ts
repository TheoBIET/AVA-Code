import { useCallback, useEffect, useRef } from 'react';

import { type CommandId, isTextField, useCommand } from '@/lib/commands';
import { copyItems, pasteItems, readItems } from '@/lib/design/clipboard';
import type { RunEdit } from '@/lib/design/editQueue';
import type { Point } from '@/lib/design/geometry';
import { isImageFile } from '@/lib/design/images';
import { backChanges, frontChanges } from '@/lib/design/layers';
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
  'design.rename',
  'design.bringToFront',
  'design.sendToBack',
  ...NUDGES.keys(),
];

/** The last copy, for when the system clipboard cannot be read back (a browser that asks first). */
let lastCopy: string | null = null;

/** How long a ⌘V waits for the page's `paste` event before it reads the clipboard itself (a paste from a menu). */
const PASTE_WAIT_MS = 120;

/** What a paste brings: image files, or text (a copy of canvas items, or anything else). */
type Pasted = { text: string | null; images: File[] };

/**
 * The clipboard read through the Clipboard API, for a paste that comes without the page's `paste` event (the menu, the
 * palette): its text, else its images; the last copy made here when it cannot be read.
 */
async function readClipboard(): Promise<Pasted> {
  let text: string | null = null;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    return { text: lastCopy, images: [] };
  }
  if (text) return { text, images: [] };
  try {
    const images: File[] = [];
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) images.push(new File([await item.getType(type)], '', { type }));
    }
    return { text: null, images: images.filter(isImageFile) };
  } catch {
    return { text: null, images: [] };
  }
}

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
  /** Rename the selected item (⌘R, or the menu). */
  onRename: () => void;
  /** Images pasted: they go on the canvas. */
  onPasteImages: (files: File[]) => void;
  /** Clipboard text that is not a copy of canvas items. */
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

  const place = useCallback(async ({ text, images }: Pasted, inPlace: boolean) => {
    const { run, select, newId, onPasteOther, onPasteImages } = latest.current;
    if (images.length > 0) {
      onPasteImages(images);
      return;
    }
    if (text === null || text === '') return;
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
  }, []);

  // ⌘V lets the page's `paste` event through (the command is `native`): it carries a pasted image or text without
  // asking for the clipboard. A paste from the menu has no such event, so the clipboard is read after a moment.
  const waiting = useRef<{ inPlace: boolean; timer: number } | null>(null);
  const paste = (inPlace: boolean) => {
    if (waiting.current) window.clearTimeout(waiting.current.timer);
    const timer = window.setTimeout(() => {
      waiting.current = null;
      void readClipboard().then((pasted) => place(pasted, inPlace));
    }, PASTE_WAIT_MS);
    waiting.current = { inPlace, timer };
  };
  const onPaste = useCallback(
    (e: ClipboardEvent) => {
      if (!latest.current.visible) return;
      const at = document.activeElement;
      if (!at?.closest('[data-command-scope="design"]') || isTextField(at)) return;
      e.preventDefault();
      const inPlace = waiting.current?.inPlace ?? false;
      if (waiting.current) window.clearTimeout(waiting.current.timer);
      waiting.current = null;
      const images = [...(e.clipboardData?.files ?? [])].filter(isImageFile);
      const text = e.clipboardData?.getData('text/plain') ?? '';
      void place({ text: text || null, images }, inPlace);
    },
    [place],
  );
  useEffect(() => {
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('paste', onPaste);
      if (waiting.current) window.clearTimeout(waiting.current.timer);
    };
  }, [onPaste]);

  /** Runs one of the canvas's editing commands on the selection: from its key, or from the canvas menu. */
  const perform = (id: CommandId) => {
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
        paste(id === 'design.pasteInPlace');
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
    } else if (id === 'design.rename') {
      if (ids.length === 1) latest.current.onRename();
    } else if (id === 'design.bringToFront') {
      void run(`Bring ${label} to front`, (p) => frontChanges(p, ids));
    } else if (id === 'design.sendToBack') {
      void run(`Send ${label} to back`, (p) => backChanges(p, ids));
    }
  };
  const performRef = useRef(perform);
  performRef.current = perform;

  useCommand(EDIT_COMMANDS, (id) => perform(id));

  return useCallback((id: CommandId) => performRef.current(id), []);
}
