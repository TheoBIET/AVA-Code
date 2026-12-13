import {
  ArrowLineDownIcon,
  ArrowLineUpIcon,
  ArrowSquareOutIcon,
  CameraIcon,
  ChatCircleIcon,
  ClipboardIcon,
  CopyIcon,
  CopySimpleIcon,
  PencilSimpleIcon,
  SelectionAllIcon,
  TrashIcon,
} from '@getnothing/icons';

import type { MenuItem } from '@/components/Overlay';
import { type CommandId, commandShortcut } from '@/lib/commands';
import type { MenuEntry } from '@/lib/design/canvasMenu';
import type { IconComponent } from '@/lib/icons';

/** The entries that are not commands: they act on the frame and the point right-clicked. */
type ActionEntry = 'commentHere' | 'capturePng' | 'openInBrowser';
export type MenuActions = Partial<Record<ActionEntry, () => void>>;

const ACTIONS: Record<ActionEntry, { label: string; icon: IconComponent }> = {
  commentHere: { label: 'Comment here', icon: ChatCircleIcon },
  capturePng: { label: 'Capture PNG', icon: CameraIcon },
  openInBrowser: { label: 'Open in the browser', icon: ArrowSquareOutIcon },
};

/** Each entry's words, icon and the command whose key it shows (and runs). */
const ENTRIES: Record<
  Exclude<MenuEntry, 'separator' | ActionEntry>,
  { label: string; icon: IconComponent; command: CommandId }
> = {
  copy: { label: 'Copy', icon: CopyIcon, command: 'design.copy' },
  paste: { label: 'Paste', icon: ClipboardIcon, command: 'design.paste' },
  duplicate: { label: 'Duplicate', icon: CopySimpleIcon, command: 'design.duplicate' },
  rename: { label: 'Rename', icon: PencilSimpleIcon, command: 'design.rename' },
  bringToFront: { label: 'Bring to front', icon: ArrowLineUpIcon, command: 'design.bringToFront' },
  sendToBack: { label: 'Send to back', icon: ArrowLineDownIcon, command: 'design.sendToBack' },
  selectAll: { label: 'Select all', icon: SelectionAllIcon, command: 'design.selectAll' },
  delete: { label: 'Delete', icon: TrashIcon, command: 'design.delete' },
};

const isAction = (entry: MenuEntry): entry is ActionEntry => entry in ACTIONS;

/**
 * The canvas's right-click menu (shown by the app's `ContextMenu`, kept in the window): `menuEntries`' list with each
 * entry's label, icon and key; choosing one runs its `design.*` command on the selection the right click made, or, for
 * Comment here, Capture PNG and Open in the browser, the action given (disabled without one). Delete is last and in
 * coral; it needs no confirmation, ⌘Z brings the items back.
 */
export function canvasMenuItems(
  entries: MenuEntry[],
  run: (command: CommandId) => void,
  actions: MenuActions = {},
): MenuItem[] {
  return entries.map((entry): MenuItem => {
    if (entry === 'separator') return 'separator';
    if (isAction(entry)) {
      const action = actions[entry];
      return { ...ACTIONS[entry], disabled: !action, onSelect: action };
    }
    const { label, icon, command } = ENTRIES[entry];
    return {
      label,
      icon,
      shortcut: commandShortcut(command),
      danger: entry === 'delete',
      onSelect: () => run(command),
    };
  });
}
