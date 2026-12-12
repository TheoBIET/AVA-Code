import { useCommand } from '@/lib/commands';
import { designClipboard } from '@/lib/design/clipboard';
import {
  NEW_SCREEN,
  addedRoots,
  copyNodes,
  duplicate,
  isLocked,
  newScreen,
  pasteNodes,
  wrapInFrame,
} from '@/lib/design/edits';
import type { Change, DesignState } from '@/lib/design/types';
import { notify } from '@/lib/notify';

/**
 * The Design view's commands from `lib/commands.ts` (⌘Z, ⇧⌘Z, ⌘C, ⌘V, ⌘D, ⌥⌘G, New screen), answered only while
 * the view is `active` (shown) and no text is being edited on the canvas. Their keys only reach here from inside the
 * view (the commands' `scope`); the palette runs them from anywhere. A read-only design still copies.
 */
export function useDesignCommands({
  active,
  state,
  selection,
  apply,
  undo,
  redo,
  onSelect,
}: {
  active: boolean;
  state: DesignState | null;
  selection: string[];
  apply: (label: string, changes: Change[]) => Promise<boolean>;
  undo: () => void;
  redo: () => void;
  onSelect: (ids: string[]) => void;
}) {
  /** Applies a batch that adds nodes and selects what it added. */
  const run = async (label: string, changes: Change[]) => {
    if (changes.length === 0) return;
    if (await apply(label, changes)) onSelect(addedRoots(changes));
  };

  useCommand(
    [
      'design.undo',
      'design.redo',
      'design.copy',
      'design.paste',
      'design.duplicate',
      'design.wrap',
      'design.newScreen',
    ],
    (id) => {
      if (!active || !state) return;
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused.isContentEditable) return;
      const doc = state.doc;
      if (id === 'design.copy') {
        const clip = copyNodes(doc, selection);
        if (clip) designClipboard.set(clip);
        return;
      }
      if (state.broken !== null) return;
      switch (id) {
        case 'design.undo':
          if (state.canUndo) undo();
          break;
        case 'design.redo':
          if (state.canRedo) redo();
          break;
        case 'design.paste': {
          const clip = designClipboard.get();
          if (!clip) return;
          // Into the selected frame (next to it when it is what was copied), after a selected node in its frame,
          // else onto the canvas as screens.
          const picked = selection.length === 1 ? doc.nodes[selection[0] ?? ''] : undefined;
          let target: { parent: string | null; index?: number } = { parent: null };
          if (picked?.parent && picked.type === 'frame' && !clip.roots.includes(picked.id))
            target = { parent: picked.id };
          else if (picked?.parent) {
            const index = (doc.nodes[picked.parent]?.children ?? []).indexOf(picked.id);
            target = { parent: picked.parent, index: index + 1 };
          }
          if (target.parent && isLocked(doc, target.parent)) target = { parent: null };
          void run('Paste', pasteNodes(doc, clip, target));
          break;
        }
        case 'design.duplicate':
          void run('Duplicate', duplicate(doc, selection));
          break;
        case 'design.wrap':
          if (selection.some((s) => isLocked(doc, s))) {
            notify.error('Locked layers cannot be wrapped', 'Unlock them first.');
            return;
          }
          void run('Wrap in a frame', wrapInFrame(doc, selection));
          break;
        case 'design.newScreen':
          void run(NEW_SCREEN, newScreen(doc, 'iphone'));
          break;
        default:
          break;
      }
    },
  );
}
