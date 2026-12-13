import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  COMMANDS,
  applyKeybindings,
  commandFor,
  commandShortcut,
  conflictsOf,
  designScopes,
  normalizeKey,
  shortcutLabel,
} from './commands';
import './vscodeKeymap';

// `platform.ts` reads the platform when it loads (this runs before the imports): the Mac's shortcuts, whatever
// machine runs the tests.
vi.hoisted(() => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
});

/** A key press with the fields the shortcuts read. */
function press(key: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) {
  return {
    key,
    code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
    metaKey: mods.meta ?? false,
    ctrlKey: mods.ctrl ?? false,
    altKey: mods.alt ?? false,
    shiftKey: mods.shift ?? false,
  };
}

/** A key press written as a chord: `mod+=`, `shift+1`, `v`. */
function chord(keys: string) {
  const parts = keys.split('+');
  const key = keys.endsWith('++') ? '+' : (parts.pop() ?? '');
  return press(key, {
    meta: parts.includes('mod'),
    ctrl: parts.includes('ctrl'),
    alt: parts.includes('alt'),
    shift: parts.includes('shift'),
  });
}

const keysOf = (id: string) => COMMANDS.find((c) => c.id === id)?.keys ?? [];

afterEach(() => {
  applyKeybindings([]);
});

describe('normalizeKey', () => {
  it('reads keybindings.json’s ways of writing a key', () => {
    expect(normalizeKey('Cmd+Shift+T')).toBe('mod+shift+t');
    expect(normalizeKey('command + k')).toBe('mod+k');
    expect(normalizeKey('option+z')).toBe('alt+z');
    expect(normalizeKey('Control+Tab')).toBe('ctrl+tab');
  });

  it('writes modifiers in one order, ⌘ and ⌃ apart', () => {
    expect(normalizeKey('shift+alt+cmd+p')).toBe('mod+alt+shift+p');
    expect(normalizeKey('ctrl+alt+p')).toBe('ctrl+alt+p');
    expect(normalizeKey('ctrl+cmd+shift+right')).toBe('mod+ctrl+shift+right');
  });

  it('reads VS Code’s key names, scan codes and two-chord keys', () => {
    expect(normalizeKey('cmd+k cmd+c')).toBe('mod+k mod+c');
    expect(normalizeKey('ctrl+shift+[Backquote]')).toBe('ctrl+shift+`');
    expect(normalizeKey('cmd+[KeyP]')).toBe('mod+p');
    expect(normalizeKey('shift+alt+DownArrow')).toBeNull();
    expect(normalizeKey('shift+alt+down')).toBe('alt+shift+down');
    expect(normalizeKey('Escape')).toBe('escape');
    expect(normalizeKey('shift+F12')).toBe('shift+f12');
    expect(normalizeKey('cmd++')).toBe('mod++');
  });

  it('refuses unknown modifiers and empty parts', () => {
    expect(normalizeKey('hyper+k')).toBeNull();
    expect(normalizeKey('cmd+')).toBeNull();
    expect(normalizeKey('')).toBeNull();
    expect(normalizeKey('a b c')).toBeNull();
  });
});

describe('applyKeybindings', () => {
  it('gives a command a key first, taking it from any other command', () => {
    const [first, second] = COMMANDS.filter((c) => c.keys.length > 0);
    const taken = second?.keys[0];
    if (!first || !second || !taken) throw new Error('two commands with keys expected');
    expect(applyKeybindings([{ key: taken, command: first.id }])).toEqual([]);
    expect(keysOf(first.id)[0]).toBe(taken);
    expect(keysOf(second.id)).not.toContain(taken);
  });

  it('takes one key, or every key, away with a leading minus', () => {
    const command = COMMANDS.find((c) => c.keys.length > 0);
    const key = command?.keys[0];
    if (!command || !key) throw new Error('a command with a key expected');
    applyKeybindings([{ key, command: `-${command.id}` }]);
    expect(keysOf(command.id)).not.toContain(key);
    applyKeybindings([{ command: `-${command.id}` }]);
    expect(keysOf(command.id)).toEqual([]);
  });

  it('says what it could not read, and applies the rest', () => {
    const problems = applyKeybindings([
      { key: 'mod+k' },
      { key: 'mod+k', command: 'noSuchCommand' },
      { key: 'hyper+k', command: 'palette' },
      { command: 'palette' },
      { key: 'mod+shift+y', command: 'palette' },
    ]);
    expect(problems).toEqual([
      'An entry without "command".',
      'No command "noSuchCommand".',
      '"hyper+k" is not a key: write it like "mod+shift+t".',
      'palette: a "key" is missing.',
    ]);
    expect(keysOf('palette')[0]).toBe('mod+shift+y');
  });

  it('goes back to the defaults when applied again', () => {
    const before = keysOf('palette');
    applyKeybindings([{ command: '-palette' }]);
    applyKeybindings([]);
    expect(keysOf('palette')).toEqual(before);
  });
});

describe('commandFor', () => {
  it('finds the command of a key press, ⌘ or Ctrl', () => {
    applyKeybindings([{ key: 'mod+shift+y', command: 'palette' }]);
    expect(commandFor(press('y', { meta: true, shift: true }))).toBe('palette');
    expect(commandFor(press('y', { ctrl: true, shift: true }))).toBe('palette');
    expect(commandFor(press('y', { shift: true }))).toBeNull();
  });

  it('tells ⌘ from ⌃ when a binding says ctrl', () => {
    applyKeybindings([{ key: 'ctrl+alt+j', command: 'palette' }]);
    expect(commandFor({ ...press('j', { ctrl: true, alt: true }), key: '∆' })).toBe('palette');
    expect(commandFor({ ...press('j', { meta: true, alt: true }), key: '∆' })).toBeNull();
  });

  it('runs a binding only where its when clause holds', () => {
    // ⇧⌘Y is the Debug console's: a key no command has.
    applyKeybindings([{ key: 'mod+alt+shift+y', command: 'palette', when: 'terminalFocus' }]);
    expect(commandFor(press('y', { meta: true, alt: true, shift: true }))).toBeNull();
    expect(commandFor(press('y', { meta: true, alt: true, shift: true }), { terminalFocus: true })).toBe('palette');
  });

  it('keeps the editor’s commands to editors', () => {
    expect(commandFor(press('d', { meta: true }))).toBeNull();
    expect(commandFor(press('d', { meta: true }), { editorTextFocus: true }, true)).toBe('editor.addNextOccurrence');
  });

  it('lets the last entry win, VS Code’s ids too', () => {
    applyKeybindings([
      { key: 'mod+shift+y', command: 'palette' },
      { key: 'mod+shift+y', command: 'workbench.action.quickOpen' },
    ]);
    expect(commandFor(press('y', { meta: true, shift: true }))).toBe('quickOpen');
  });

  it('reads the physical key for ⌥ chords on a Mac', () => {
    applyKeybindings([{ key: 'mod+alt+j', command: 'palette' }]);
    // ⌥J types ∆ on a Mac keyboard: the code still says J.
    expect(commandFor({ ...press('j', { meta: true, alt: true }), key: '∆' })).toBe('palette');
  });
});

describe('the Design view’s keys', () => {
  it('a card or dialog over the canvas takes no canvas key but Escape', () => {
    // A button of the proof dialog, the comment composer or a thread: inside the canvas, in a scope of their own.
    const over = designScopes('designOverlay', true);
    expect(over).toEqual({ designFocus: false, designViewFocus: false, designOverlayFocus: true });
    for (const keys of ['backspace', 'delete', 'left', 'mod+a', 'v', 'h', 'mod+z', 'mod+d', 'mod+c']) {
      expect(commandFor(chord(keys), over)).toBeNull();
    }
    expect(commandFor(chord('escape'), over)).toBe('design.escape');
    // The canvas and its panels keep them.
    const canvas = designScopes('design', true);
    expect(canvas).toEqual({ designFocus: true, designViewFocus: true, designOverlayFocus: false });
    expect(commandFor(chord('backspace'), canvas)).toBe('design.delete');
    // Elsewhere in the view: undo and redo only.
    expect(designScopes('designView', true)).toEqual({
      designFocus: false,
      designViewFocus: true,
      designOverlayFocus: false,
    });
    expect(designScopes(null, false)).toEqual({
      designFocus: false,
      designViewFocus: false,
      designOverlayFocus: false,
    });
  });

  it('design keys win on the canvas and change nothing elsewhere', () => {
    const on = { designFocus: true, designViewFocus: true };
    expect(commandFor(chord('mod+='), on)).toBe('design.zoomIn');
    expect(commandFor(chord('mod+='), {})).toBe('zoomIn');
    expect(commandFor(chord('shift+1'), on)).toBe('design.zoomFit');
    expect(commandFor(chord('v'), on)).toBe('design.tool.move');
    expect(commandFor(chord('v'), { ...on, inputFocus: true })).toBeNull();
    expect(commandFor(chord('v'), {})).toBeNull();
  });

  it('gives every tool and zoom its key on the canvas only', () => {
    const on = { designFocus: true, designViewFocus: true };
    const expected: [string, string][] = [
      ['h', 'design.tool.hand'],
      ['f', 'design.tool.frame'],
      ['s', 'design.tool.section'],
      ['c', 'design.tool.comment'],
      ['i', 'design.tool.image'],
      ['shift+0', 'design.zoomActual'],
      ['shift+2', 'design.zoomSelection'],
      ['mod+-', 'design.zoomOut'],
      ['mod+shift+=', 'design.zoomIn'],
      ['escape', 'design.escape'],
    ];
    for (const [keys, id] of expected) {
      expect(commandFor(chord(keys), on)).toBe(id);
      expect(commandFor(chord(keys), {})).not.toBe(id);
    }
    expect(commandFor(chord('mod+-'), {})).toBe('zoomOut');
  });

  it('design.paste wins on the canvas, mod+shift+v elsewhere is unchanged', () => {
    expect(commandFor(chord('mod+shift+v'), { designFocus: true })).toBe('design.pasteInPlace');
    expect(commandFor(chord('mod+shift+v'), {})).not.toBe('design.pasteInPlace');
    expect(commandFor(chord('mod+shift+v'), {})).toBe('markdownPreview');
    expect(commandFor(chord('mod+v'), { designFocus: true })).toBe('design.paste');
    expect(commandFor(chord('mod+v'), {})).toBeNull();
  });

  it('renames and restacks on the canvas only', () => {
    const on = { designFocus: true, designViewFocus: true };
    expect(commandFor(chord('mod+r'), on)).toBe('design.rename');
    expect(commandFor(chord('mod+alt+]'), on)).toBe('design.bringToFront');
    expect(commandFor(chord('mod+alt+['), on)).toBe('design.sendToBack');
    // The physical keys on a Mac, where ⌥ changes the character.
    expect(commandFor({ ...press('‘', { meta: true, alt: true }), code: 'BracketRight' }, on)).toBe(
      'design.bringToFront',
    );
    expect(commandFor(chord('mod+r'), { ...on, inputFocus: true })).toBeNull();
  });

  it('mod+alt+] is free outside the canvas', () => {
    expect(commandFor(chord('mod+alt+]'), {})).toBeNull();
    expect(commandFor(chord('mod+alt+['), {})).toBeNull();
    expect(commandFor(chord('mod+r'), {})).toBeNull();
    // The editor's fold keys are unchanged.
    expect(commandFor(chord('mod+alt+]'), { editorTextFocus: true }, true)).toBe('editor.unfold');
  });

  it('arrows nudge only on the canvas', () => {
    const on = { designFocus: true, designViewFocus: true };
    expect(commandFor(press('ArrowLeft'), {})).toBeNull();
    expect(commandFor(chord('left'), {})).toBeNull();
    expect(commandFor(press('ArrowLeft'), on)).toBe('design.nudgeLeft');
    expect(commandFor(press('ArrowDown', { shift: true }), on)).toBe('design.nudgeDownBig');
    expect(commandFor(press('ArrowLeft'), { ...on, inputFocus: true })).toBeNull();
  });

  it('gives the editing keys to the canvas only, and leaves copy to selected text', () => {
    const on = { designFocus: true, designViewFocus: true };
    const expected: [string, string][] = [
      ['mod+c', 'design.copy'],
      ['mod+d', 'design.duplicate'],
      ['mod+a', 'design.selectAll'],
      ['backspace', 'design.delete'],
      ['delete', 'design.delete'],
      ['mod+/', 'design.shortcuts'],
      ['shift+/', 'design.shortcuts'],
      ['mod+z', 'design.undo'],
      ['mod+shift+z', 'design.redo'],
    ];
    for (const [keys, id] of expected) {
      expect(commandFor(chord(keys), on)).toBe(id);
      expect(commandFor(chord(keys), {})).toBeNull();
    }
    // Text selected in the view: ⌘C is the browser's.
    expect(commandFor(chord('mod+c'), { ...on, textSelected: true })).toBeNull();
    // Undo and redo work anywhere in the view, but not in its fields.
    expect(commandFor(chord('mod+z'), { designViewFocus: true })).toBe('design.undo');
    expect(commandFor(chord('mod+z'), { designViewFocus: true, inputFocus: true })).toBeNull();
    // ? typed as ⇧/ opens the sheet.
    expect(commandFor(press('?', { shift: true }), on)).toBe('design.shortcuts');
    // In an editor, its own keys still win.
    expect(commandFor(chord('mod+d'), { editorTextFocus: true }, true)).toBe('editor.addNextOccurrence');
  });
});

describe('conflictsOf', () => {
  it('finds two commands on one key in the same place', () => {
    applyKeybindings([{ key: 'mod+p', command: 'palette' }]);
    expect(conflictsOf('palette')).toEqual([{ key: 'mod+p', others: ['quickOpen'] }]);
    // An editor command on an app command's key is no conflict: the editor's wins in editors only.
    expect(conflictsOf('editor.addCursorAbove')).toEqual([]);
  });
});

describe('shortcutLabel', () => {
  it('writes two-chord keys and named keys', () => {
    expect(shortcutLabel('mod+; a')).toBe('⌘; A');
    expect(shortcutLabel('mod++')).toBe('⌘+');
    expect(shortcutLabel('shift+f12')).toBe('⇧F12');
  });

  it('writes keys as the Mac does, modifiers in its order', () => {
    expect(shortcutLabel('mod+shift+k')).toBe('⇧⌘K');
    expect(shortcutLabel('mod+alt+shift+p')).toBe('⌥⇧⌘P');
    expect(shortcutLabel('ctrl+tab')).toBe('⌃Tab');
    expect(shortcutLabel('mod+up')).toBe('⌘↑');
  });

  it('shows a command’s first key, or nothing', () => {
    applyKeybindings([{ key: 'mod+shift+y', command: 'palette' }]);
    expect(commandShortcut('palette')).toBe('⇧⌘Y');
    applyKeybindings([{ command: '-palette' }]);
    expect(commandShortcut('palette')).toBeUndefined();
  });
});
