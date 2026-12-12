import { afterEach, describe, expect, it, vi } from 'vitest';

import { COMMANDS, applyKeybindings } from './commands';
import { VSCODE_COMMANDS, importVsCodeKeybindings, mergeKeybindings } from './vscodeKeymap';

vi.hoisted(() => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
});

afterEach(() => {
  applyKeybindings([]);
});

describe('VSCODE_COMMANDS', () => {
  it('maps the most used VS Code commands to commands AVA has', () => {
    const ids = new Set<string>(COMMANDS.map((c) => c.id));
    expect(Object.keys(VSCODE_COMMANDS).length).toBeGreaterThanOrEqual(100);
    for (const [vscode, ava] of Object.entries(VSCODE_COMMANDS)) expect(ids.has(ava), vscode).toBe(true);
    expect(VSCODE_COMMANDS['workbench.action.quickOpen']).toBe('quickOpen');
    expect(VSCODE_COMMANDS['editor.action.commentLine']).toBe('editor.toggleComment');
    expect(VSCODE_COMMANDS['workbench.action.terminal.toggleTerminal']).toBe('togglePanel');
  });
});

describe('importVsCodeKeybindings', () => {
  it('writes AVA’s ids and keys, keeps when and args, reports the rest', () => {
    const report = importVsCodeKeybindings([
      { key: 'cmd+shift+d', command: 'editor.action.copyLinesDownAction', when: 'editorTextFocus' },
      { key: 'ctrl+k ctrl+c', command: 'editor.action.addCommentLine' },
      { key: 'cmd+d', command: '-editor.action.addSelectionToNextFindMatch' },
      { key: 'cmd+t', command: 'workbench.action.terminal.sendSequence', args: { text: 'ls\n' } },
      { key: 'cmd+t', command: 'workbench.action.terminal.sendSequence' },
      { key: 'cmd+c', command: 'editor.action.clipboardCopyAction' },
      { key: 'cmd+numpad_add', command: 'workbench.action.zoomIn' },
      { key: 'cmd+e', command: 'gitlens.showQuickCommitFileDetails' },
    ]);
    expect(report.entries).toEqual([
      { key: 'mod+shift+d', command: 'editor.copyLineDown', when: 'editorTextFocus' },
      { key: 'ctrl+k ctrl+c', command: 'editor.addComment' },
      { key: 'mod+d', command: '-editor.addNextOccurrence' },
    ]);
    expect(report.unmapped).toEqual(['workbench.action.terminal.sendSequence', 'gitlens.showQuickCommitFileDetails']);
    expect(report.badKeys).toEqual(['cmd+numpad_add']);
  });

  it('gives an imported file the same effect as AVA’s own', () => {
    const { entries } = importVsCodeKeybindings([{ key: 'cmd+shift+o', command: 'workbench.action.quickOpen' }]);
    expect(applyKeybindings(entries)).toEqual([]);
    expect(COMMANDS.find((c) => c.id === 'quickOpen')?.keys[0]).toBe('mod+shift+o');
  });

  it('merges without writing an entry twice', () => {
    const entry = { key: 'mod+e', command: 'quickOpen' };
    expect(mergeKeybindings([entry], [{ ...entry }, { key: 'mod+r', command: 'search' }])).toEqual([
      entry,
      { key: 'mod+r', command: 'search' },
    ]);
  });
});
