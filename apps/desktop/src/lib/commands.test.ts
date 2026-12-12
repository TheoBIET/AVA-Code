import { afterEach, describe, expect, it, vi } from 'vitest';

import { COMMANDS, applyKeybindings, commandFor, commandShortcut, normalizeKey, shortcutLabel } from './commands';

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

  it('writes modifiers in one order, and Ctrl with ⌥ as mod', () => {
    expect(normalizeKey('shift+alt+cmd+p')).toBe('mod+alt+shift+p');
    expect(normalizeKey('ctrl+alt+p')).toBe('mod+alt+p');
  });

  it('refuses unknown modifiers and empty parts', () => {
    expect(normalizeKey('hyper+k')).toBeNull();
    expect(normalizeKey('cmd++')).toBeNull();
    expect(normalizeKey('')).toBeNull();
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

  it('reads the physical key for ⌥ chords on a Mac', () => {
    applyKeybindings([{ key: 'mod+alt+j', command: 'palette' }]);
    // ⌥J types ∆ on a Mac keyboard: the code still says J.
    expect(commandFor({ ...press('j', { meta: true, alt: true }), key: '∆' })).toBe('palette');
  });
});

describe('shortcutLabel', () => {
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
