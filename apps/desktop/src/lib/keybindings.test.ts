import { describe, expect, it, vi } from 'vitest';

import { changedByUser, withDefaults, withKey, withoutKey } from './keybindings';

vi.hoisted(() => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
});

vi.mock('./api', () => ({ api: {} }));

describe('changing a key from Settings', () => {
  it('takes a default key away with -command and adds the new one', () => {
    expect(withKey([], 'togglePanel', 'mod+shift+j', 'ctrl+`')).toEqual([
      { key: 'ctrl+`', command: '-togglePanel' },
      { key: 'mod+shift+j', command: 'togglePanel' },
    ]);
  });

  it('replaces a key the file gave in place, VS Code ids included', () => {
    const entries = [{ key: 'mod+shift+j', command: 'workbench.action.terminal.toggleTerminal' }];
    expect(withKey(entries, 'togglePanel', 'mod+alt+j', 'mod+shift+j')).toEqual([
      { key: 'mod+alt+j', command: 'workbench.action.terminal.toggleTerminal' },
    ]);
  });

  it('keeps an editor command’s when', () => {
    expect(withKey([], 'editor.toggleComment', 'mod+shift+7', null, 'editorTextFocus')).toEqual([
      { key: 'mod+shift+7', command: 'editor.toggleComment', when: 'editorTextFocus' },
    ]);
  });

  it('removes a key, and goes back to the defaults', () => {
    const entries = [
      { key: 'mod+shift+j', command: 'togglePanel' },
      { key: 'mod+n', command: 'newProject' },
    ];
    expect(withoutKey(entries, 'togglePanel', 'mod+shift+j')).toEqual([{ key: 'mod+n', command: 'newProject' }]);
    expect(withoutKey([], 'togglePanel', 'ctrl+`')).toEqual([{ key: 'ctrl+`', command: '-togglePanel' }]);
    expect(withDefaults(entries, 'togglePanel')).toEqual([{ key: 'mod+n', command: 'newProject' }]);
    expect(changedByUser(entries, 'togglePanel')).toBe(true);
    expect(changedByUser(entries, 'quickOpen')).toBe(false);
  });
});
