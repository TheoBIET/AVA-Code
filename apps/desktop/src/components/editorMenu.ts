import type { EditorView } from '@codemirror/view';
import { AtSign, Clipboard, Copy, MessageSquarePlus, Scissors, Sparkles } from 'lucide-react';

import { addToChatFrom } from '@/lib/chatQuote';
import { commandShortcut, runCommand } from '@/lib/commands';
import { EDITOR_RUNS } from '@/lib/editorCommands';
import { notify } from '@/lib/notify';
import { keyLabel } from '@/lib/platform';

import type { MenuItem } from './Overlay';

/**
 * The editor's own menu (a right click in a file, a diff or a read-only view): the selection to an agent first, then the
 * language server's moves, then the clipboard.
 */
export function editorMenu(view: EditorView): MenuItem[] {
  const readOnly = view.state.readOnly;
  const selected = view.state.selection.ranges.some((r) => !r.empty);
  const run = (id: keyof typeof EDITOR_RUNS) => () => {
    view.focus();
    EDITOR_RUNS[id](view);
  };
  const text = () => view.state.selection.ranges.map((r) => view.state.sliceDoc(r.from, r.to)).join('\n');
  const copy = () => navigator.clipboard.writeText(text()).catch((e: unknown) => notify.error('Couldn’t copy', e));
  return [
    {
      label: selected ? 'Add to chat' : 'Add the line to chat',
      icon: MessageSquarePlus,
      shortcut: commandShortcut('addToChat'),
      onSelect: () => addToChatFrom(view),
    },
    {
      label: 'Mention in Claude Code',
      icon: AtSign,
      shortcut: commandShortcut('sendToClaude'),
      onSelect: () => {
        view.focus();
        runCommand('sendToClaude');
      },
    },
    ...(readOnly
      ? []
      : [
          {
            label: 'Edit with AI…',
            icon: Sparkles,
            shortcut: commandShortcut('editor.inlineEdit'),
            onSelect: run('editor.inlineEdit'),
          },
        ]),
    'separator',
    {
      label: 'Go to definition',
      shortcut: commandShortcut('editor.goToDefinition'),
      onSelect: run('editor.goToDefinition'),
    },
    {
      label: 'Find all references',
      shortcut: commandShortcut('editor.findReferences'),
      onSelect: run('editor.findReferences'),
    },
    ...(readOnly
      ? []
      : [{ label: 'Rename symbol', shortcut: commandShortcut('editor.rename'), onSelect: run('editor.rename') }]),
    'separator',
    ...(readOnly
      ? []
      : [
          {
            label: 'Cut',
            icon: Scissors,
            shortcut: keyLabel('⌘X'),
            disabled: !selected,
            onSelect: () => {
              void copy().then(() => view.dispatch(view.state.replaceSelection('')));
            },
          },
        ]),
    { label: 'Copy', icon: Copy, shortcut: keyLabel('⌘C'), disabled: !selected, onSelect: () => void copy() },
    ...(readOnly
      ? []
      : [
          {
            label: 'Paste',
            icon: Clipboard,
            shortcut: keyLabel('⌘V'),
            onSelect: () => {
              void navigator.clipboard.readText().then(
                (pasted) => {
                  view.focus();
                  view.dispatch(view.state.replaceSelection(pasted));
                },
                (e: unknown) => notify.error('Couldn’t paste', e),
              );
            },
          },
        ]),
  ];
}
