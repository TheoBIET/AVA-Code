import { createContext, useContext, useEffect, useRef } from 'react';

import { isMac } from './platform';

/**
 * Whether the project around a component is the one on screen. Projects opened once stay mounted, hidden, so their
 * terminals and agents keep running: a hidden one does not answer commands.
 */
export const ActiveProject = createContext(true);

/**
 * AVA's commands: each has a name, a shortcut and a place in the ⌘K palette. A key press or the palette emits the
 * command; the component that owns it listens with `useCommand`. So shortcuts live in one table, like VS Code's
 * keybindings, and no component needs to know who triggered it.
 */
export type CommandId =
  | 'palette'
  | 'quickOpen'
  | 'commands'
  | 'home'
  | 'settings'
  | 'profile'
  | 'newProject'
  | 'joinShared'
  | 'nextProject'
  | 'previousProject'
  | 'project1'
  | 'project2'
  | 'project3'
  | 'project4'
  | 'project5'
  | 'project6'
  | 'project7'
  | 'project8'
  | 'project9'
  | 'nextView'
  | 'previousView'
  | 'view.1'
  | 'view.2'
  | 'view.3'
  | 'view.4'
  | 'view.5'
  | 'view.6'
  | 'view.7'
  | 'view.8'
  | 'view.9'
  | 'view.overview'
  | 'view.tasks'
  | 'newTask'
  | 'view.sessions'
  | 'view.team'
  | 'view.room'
  | 'view.code'
  | 'view.design'
  | 'view.skills'
  | 'view.mcp'
  | 'toggleExplorer'
  | 'toggleProjects'
  | 'toggleSessions'
  | 'newSession'
  | 'importSessions'
  | 'removeMergedSessions'
  | 'newTerminal'
  | 'togglePanel'
  | 'newPanelTerminal'
  | 'clearTerminal'
  | 'findInTerminal'
  | 'newBrowser'
  | 'selectElements'
  | 'showFiles'
  | 'showChanges'
  | 'search'
  | 'findInExplorer'
  | 'save'
  | 'saveAll'
  | 'formatDocument'
  | 'toggleWordWrap'
  | 'reopenClosedEditor'
  | 'navigateBack'
  | 'openKeybindings'
  | 'sendToClaude'
  | 'gitFetch'
  | 'runTask'
  | 'gitPull'
  | 'gitPush'
  | 'gitSync'
  | 'gitSwitchBranch'
  | 'gitCommit'
  | 'openChanges'
  | 'navigateForward'
  | 'goToSymbol'
  | 'goToWorkspaceSymbol'
  | 'revealInExplorer'
  | 'closeAllEditors'
  | 'pinEditor'
  | 'revertFile'
  | 'markdownPreview'
  | 'closeEditor'
  | 'nextEditor'
  | 'previousEditor'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'dictate'
  | 'splitRight'
  | 'splitDown'
  | 'design.undo'
  | 'design.redo'
  | 'design.copy'
  | 'design.paste'
  | 'design.duplicate'
  | 'design.wrap'
  | 'design.newScreen';

export type Command = {
  id: CommandId;
  label: string;
  group: 'General' | 'Navigation' | 'Projects' | 'Views' | 'Files' | 'Editor' | 'Appearance' | 'Design';
  /** In the `mod+shift+k` form: `mod` is ⌘ on a Mac, and Ctrl works too. */
  keys: string[];
  /**
   * Keys that only count inside an element with `data-command-scope` of this value and never in a text field, so the
   * Design view's ⌘C, ⌘V and ⌘Z leave copy, paste and undo alone everywhere else. `design` is the canvas and the
   * layers, and also gives way while text is selected; `designView` is the whole view (undo and redo).
   */
  scope?: 'design' | 'designView';
  /** Left out of the palette. */
  hidden?: boolean;
};

const PROJECT_SLOTS = [
  'project1',
  'project2',
  'project3',
  'project4',
  'project5',
  'project6',
  'project7',
  'project8',
  'project9',
] as const satisfies CommandId[];

const projectSlots: Command[] = PROJECT_SLOTS.map((id, i) => ({
  id,
  label: `Go to project ${i + 1}`,
  group: 'Projects',
  keys: [`mod+${i + 1}`],
  hidden: true,
}));

/** ⌃1…⌃9: the 1st to 9th view of the sidebar, in the order the user gave it. */
export const VIEW_SLOTS = [
  'view.1',
  'view.2',
  'view.3',
  'view.4',
  'view.5',
  'view.6',
  'view.7',
  'view.8',
  'view.9',
] as const satisfies CommandId[];

const viewSlots: Command[] = VIEW_SLOTS.map((id, i) => ({
  id,
  label: `Show view ${i + 1} of the sidebar`,
  group: 'Views',
  keys: [`ctrl+${i + 1}`],
}));

export const COMMANDS: Command[] = [
  { id: 'palette', label: 'Search everything', group: 'General', keys: ['mod+k'], hidden: true },
  { id: 'quickOpen', label: 'Go to file…', group: 'Files', keys: ['mod+p'] },
  { id: 'commands', label: 'Show all commands', group: 'General', keys: ['mod+shift+p'] },
  { id: 'home', label: 'Go to Home', group: 'General', keys: ['mod+shift+h'] },
  { id: 'settings', label: 'Open settings', group: 'General', keys: ['mod+,'] },
  { id: 'sendToClaude', label: 'Mention the selection in Claude Code', group: 'Editor', keys: ['mod+alt+k'] },
  { id: 'openKeybindings', label: 'Edit keyboard shortcuts (keybindings.json)', group: 'General', keys: [] },
  { id: 'profile', label: 'Go to your profile', group: 'General', keys: ['mod+shift+u'] },
  { id: 'newProject', label: 'New project', group: 'Projects', keys: ['mod+n'] },
  { id: 'joinShared', label: 'Join a shared project…', group: 'Projects', keys: [] },
  { id: 'nextProject', label: 'Next project', group: 'Projects', keys: ['mod+alt+down', 'ctrl+alt+down'] },
  { id: 'previousProject', label: 'Previous project', group: 'Projects', keys: ['mod+alt+up', 'ctrl+alt+up'] },
  ...projectSlots,
  { id: 'nextView', label: 'Next tab', group: 'Views', keys: ['mod+shift+]', 'mod+alt+right'] },
  { id: 'previousView', label: 'Previous tab', group: 'Views', keys: ['mod+shift+[', 'mod+alt+left'] },
  ...viewSlots,
  // The views by name are the palette's (it lists the open project's), and have no keys of their own: kept so
  // keybindings.json files naming them still work.
  { id: 'view.overview', label: 'Show overview', group: 'Views', keys: [], hidden: true },
  { id: 'view.tasks', label: 'Show tasks', group: 'Views', keys: [], hidden: true },
  { id: 'newTask', label: 'New task', group: 'Views', keys: [] },
  // Sessions are in the sidebar now: kept so keybindings.json files naming it still work.
  { id: 'view.sessions', label: 'Show sessions', group: 'Views', keys: [], hidden: true },
  { id: 'view.team', label: 'Show team', group: 'Views', keys: [], hidden: true },
  { id: 'view.room', label: 'Show the room', group: 'Views', keys: [] },
  { id: 'view.code', label: 'Show code', group: 'Views', keys: [], hidden: true },
  { id: 'view.design', label: 'Show design', group: 'Views', keys: [], hidden: true },
  { id: 'view.skills', label: 'Show skills', group: 'Views', keys: [], hidden: true },
  { id: 'view.mcp', label: 'Show MCP servers', group: 'Views', keys: [] },
  { id: 'toggleSessions', label: 'Show or hide sessions', group: 'Files', keys: ['ctrl+b'] },
  { id: 'newSession', label: 'New session…', group: 'Files', keys: [] },
  { id: 'importSessions', label: 'Bring in worktrees started outside AVA…', group: 'Files', keys: [] },
  { id: 'removeMergedSessions', label: 'Remove merged sessions…', group: 'Files', keys: [] },
  { id: 'toggleExplorer', label: 'Show or hide the file explorer', group: 'Files', keys: ['ctrl+shift+b', 'mod+b'] },
  { id: 'toggleProjects', label: 'Fold or unfold the sidebar', group: 'Navigation', keys: ['mod+alt+b'] },
  { id: 'newTerminal', label: 'New terminal tab', group: 'Editor', keys: ['ctrl+shift+`'] },
  { id: 'togglePanel', label: 'Show or hide the terminal panel', group: 'Editor', keys: ['ctrl+`'] },
  { id: 'newPanelTerminal', label: 'New terminal in the panel', group: 'Editor', keys: [] },
  { id: 'clearTerminal', label: 'Clear the terminal', group: 'Editor', keys: [] },
  { id: 'findInTerminal', label: 'Find in the terminal', group: 'Editor', keys: [] },
  { id: 'newBrowser', label: 'New browser tab', group: 'Editor', keys: ['mod+alt+o'] },
  {
    id: 'selectElements',
    label: 'Select elements in the browser to annotate',
    group: 'Editor',
    keys: ['mod+shift+c'],
  },
  { id: 'runTask', label: 'Run a script or task', group: 'Files', keys: [] },
  { id: 'gitCommit', label: 'Git: commit', group: 'Files', keys: [] },
  { id: 'gitSwitchBranch', label: 'Git: switch or create a branch', group: 'Files', keys: [] },
  { id: 'gitSync', label: 'Git: sync (pull, then push)', group: 'Files', keys: [] },
  { id: 'gitPull', label: 'Git: pull', group: 'Files', keys: [] },
  { id: 'gitPush', label: 'Git: push', group: 'Files', keys: [] },
  { id: 'gitFetch', label: 'Git: fetch', group: 'Files', keys: [] },
  { id: 'showFiles', label: 'Show files', group: 'Files', keys: ['mod+shift+e'] },
  { id: 'showChanges', label: 'Show changes', group: 'Files', keys: ['mod+shift+g', 'ctrl+shift+g'] },
  { id: 'search', label: 'Search in files', group: 'Files', keys: ['mod+shift+f'] },
  { id: 'findInExplorer', label: 'Find in the explorer', group: 'Files', keys: ['mod+alt+f'] },
  { id: 'save', label: 'Save', group: 'Editor', keys: ['mod+s'] },
  { id: 'saveAll', label: 'Save all', group: 'Editor', keys: ['mod+alt+s'] },
  { id: 'formatDocument', label: 'Format document', group: 'Editor', keys: ['alt+shift+f'] },
  { id: 'toggleWordWrap', label: 'Turn word wrap on or off', group: 'Editor', keys: ['alt+z'] },
  { id: 'reopenClosedEditor', label: 'Reopen closed tab', group: 'Editor', keys: ['mod+shift+t'] },
  { id: 'navigateBack', label: 'Go back', group: 'Editor', keys: ['ctrl+-'] },
  { id: 'openChanges', label: "Show the file's changes", group: 'Editor', keys: [] },
  { id: 'navigateForward', label: 'Go forward', group: 'Editor', keys: ['ctrl+shift+-'] },
  { id: 'goToSymbol', label: 'Go to a symbol in the file…', group: 'Editor', keys: ['mod+shift+o'] },
  { id: 'goToWorkspaceSymbol', label: 'Go to a symbol in the workspace…', group: 'Editor', keys: ['mod+t'] },
  { id: 'revealInExplorer', label: 'Show the file in the explorer', group: 'Files', keys: [] },
  { id: 'closeAllEditors', label: 'Close all tabs in this group', group: 'Editor', keys: [] },
  { id: 'pinEditor', label: 'Pin or unpin the tab', group: 'Editor', keys: [] },
  { id: 'revertFile', label: 'Revert to the saved file', group: 'Editor', keys: [] },
  { id: 'markdownPreview', label: 'Show or hide Markdown preview', group: 'Editor', keys: ['mod+shift+v'] },
  { id: 'splitRight', label: 'Split editor right', group: 'Editor', keys: ['mod+\\'] },
  { id: 'splitDown', label: 'Split editor down', group: 'Editor', keys: ['mod+shift+\\'] },
  { id: 'closeEditor', label: 'Close tab', group: 'Editor', keys: ['mod+w'] },
  { id: 'nextEditor', label: 'Next file', group: 'Editor', keys: ['ctrl+tab', 'mod+alt+pagedown'] },
  { id: 'previousEditor', label: 'Previous file', group: 'Editor', keys: ['ctrl+shift+tab', 'mod+alt+pageup'] },
  { id: 'zoomIn', label: 'Zoom in', group: 'Appearance', keys: ['mod+=', 'mod+shift+=', 'mod++', 'mod+shift++'] },
  { id: 'zoomOut', label: 'Zoom out', group: 'Appearance', keys: ['mod+-'] },
  { id: 'zoomReset', label: 'Reset zoom', group: 'Appearance', keys: ['mod+0'] },
  { id: 'dictate', label: 'Start or stop dictation', group: 'General', keys: ['mod+shift+d'] },
  { id: 'design.undo', label: 'Design: undo', group: 'Design', keys: ['mod+z'], scope: 'designView' },
  { id: 'design.redo', label: 'Design: redo', group: 'Design', keys: ['mod+shift+z'], scope: 'designView' },
  { id: 'design.copy', label: 'Design: copy', group: 'Design', keys: ['mod+c'], scope: 'design' },
  { id: 'design.paste', label: 'Design: paste', group: 'Design', keys: ['mod+v'], scope: 'design' },
  { id: 'design.duplicate', label: 'Design: duplicate', group: 'Design', keys: ['mod+d'], scope: 'design' },
  { id: 'design.wrap', label: 'Design: wrap in a frame', group: 'Design', keys: ['mod+alt+g'], scope: 'design' },
  { id: 'design.newScreen', label: 'Design: new screen', group: 'Design', keys: [], scope: 'design' },
];

const EVENT = 'ava:command';

const known = new Set<string>(COMMANDS.map((c) => c.id));
const isCommand = (value: unknown): value is CommandId => typeof value === 'string' && known.has(value);

export function runCommand(id: CommandId) {
  window.dispatchEvent(new CustomEvent<CommandId>(EVENT, { detail: id }));
}

/** Calls `handler` when the command runs; the latest handler, without re-subscribing. */
export function useCommand(id: CommandId | CommandId[], handler: (id: CommandId) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  const active = useContext(ActiveProject);
  const ids = Array.isArray(id) ? id.join(' ') : id;
  useEffect(() => {
    if (!active) return undefined;
    const wanted = new Set(ids.split(' '));
    const listener = (event: Event) => {
      if (!(event instanceof CustomEvent) || !isCommand(event.detail)) return;
      if (wanted.has(event.detail)) latest.current(event.detail);
    };
    window.addEventListener(EVENT, listener);
    return () => window.removeEventListener(EVENT, listener);
  }, [ids, active]);
}

/** The key press as `mod+shift+k`; ⌘ and Ctrl both count as `mod`, and Ctrl alone as `ctrl` too. */
function chords(event: KeyboardEvent): string[] {
  const key = KEYS[event.key] ?? (event.code.startsWith('Digit') ? event.code.slice(5) : event.key.toLowerCase());
  const shift = event.shiftKey ? 'shift+' : '';
  const alt = event.altKey ? 'alt+' : '';
  const out: string[] = [];
  // Ctrl alone first reads as `ctrl`, so ⌃1 shows a tab while ⌘1 opens a project.
  if (event.ctrlKey && !event.metaKey) out.push(`ctrl+${alt}${shift}${key}`);
  if (event.metaKey || event.ctrlKey) out.push(`mod+${alt}${shift}${key}`);
  if (!event.metaKey && !event.ctrlKey) out.push(`${alt}${shift}${key}`);
  return out;
}

const KEYS: Record<string, string> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Tab: 'tab',
  '}': ']',
  '{': '[',
  '+': '+',
  _: '-',
  '|': '\\',
};

const SCOPES = new Map(COMMANDS.flatMap((c) => (c.scope ? [[c.id, c.scope] as const] : [])));

/** Whether keys typed in `el` are text: a field, a text area or something editable. */
export function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null;
}

/** Whether text is selected in the page: then ⌘C and friends are the browser's, not a scope's. */
function hasTextSelected(): boolean {
  const selection = window.getSelection();
  return selection !== null && !selection.isCollapsed && selection.toString() !== '';
}

const byChord = new Map<string, CommandId>();
for (const command of COMMANDS) for (const key of command.keys) byChord.set(key, command.id);
const DEFAULT_KEYS = new Map(COMMANDS.map((c) => [c.id, [...c.keys]]));

/** A key as keybindings.json may write it (`Cmd+Shift+T`, `option+z`) in this table's form, or null. */
export function normalizeKey(key: string): string | null {
  const parts = key.toLowerCase().replace(/\s+/g, '').split('+');
  const last = parts.pop();
  if (!last || parts.some((p) => !p)) return null;
  const aliases: Record<string, string> = {
    cmd: 'mod',
    command: 'mod',
    meta: 'mod',
    option: 'alt',
    opt: 'alt',
    control: 'ctrl',
  };
  const mods = new Set(parts.map((p) => aliases[p] ?? p));
  if ([...mods].some((m) => !['mod', 'ctrl', 'alt', 'shift'].includes(m))) return null;
  // As chords() and commandFor() build them; with ⌥, Ctrl reads as `mod`.
  const ctrlAlone = mods.has('ctrl') && !mods.has('mod') && !mods.has('alt');
  let head = '';
  if (ctrlAlone) head = 'ctrl+';
  else if (mods.has('mod') || mods.has('ctrl')) head = 'mod+';
  return `${head}${mods.has('alt') ? 'alt+' : ''}${mods.has('shift') ? 'shift+' : ''}${last}`;
}

/**
 * keybindings.json applied over the defaults: `{ key, command }` gives the command that key (first, so menus show it)
 * and takes it from any other; `-command` takes a key away (every key without one). Returns what could not be read.
 */
export function applyKeybindings(entries: unknown[]): string[] {
  for (const command of COMMANDS) command.keys = [...(DEFAULT_KEYS.get(command.id) ?? [])];
  const problems: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !('command' in entry) || typeof entry.command !== 'string') {
      problems.push('An entry without "command".');
      continue;
    }
    const remove = entry.command.startsWith('-');
    const id = remove ? entry.command.slice(1) : entry.command;
    const command = COMMANDS.find((c) => c.id === id);
    if (!command) {
      problems.push(`No command "${id}".`);
      continue;
    }
    const raw = 'key' in entry && typeof entry.key === 'string' ? entry.key : null;
    const key = raw === null ? null : normalizeKey(raw);
    if (raw !== null && key === null) {
      problems.push(`"${raw}" is not a key: write it like "mod+shift+t".`);
      continue;
    }
    if (remove) {
      command.keys = key ? command.keys.filter((k) => k !== key) : [];
      continue;
    }
    if (!key) {
      problems.push(`${id}: a "key" is missing.`);
      continue;
    }
    for (const other of COMMANDS) other.keys = other.keys.filter((k) => k !== key);
    command.keys = [key, ...command.keys];
  }
  byChord.clear();
  for (const command of COMMANDS) for (const key of command.keys) byChord.set(key, command.id);
  return problems;
}

/**
 * Runs the command of each key press, in the whole window. In rich text ⌘B stays bold; elsewhere fields keep their
 * plain keys, since every command needs a modifier but Ctrl+Tab.
 */
export function useShortcuts() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const id = commandFor(event);
      if (!id) return;
      // Holding the dictation keys talks: their repeats are not new presses.
      if (event.repeat && id === 'dictate') {
        event.preventDefault();
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (id === 'toggleExplorer' && target?.closest('.ProseMirror')) return;
      const scope = SCOPES.get(id);
      if (
        scope &&
        (!target?.closest(`[data-command-scope="${scope}"]`) ||
          isTextField(target) ||
          (scope === 'design' && hasTextSelected()))
      )
        return;
      event.preventDefault();
      runCommand(id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

/** The command a key press runs, if any. */
export function commandFor(event: KeyboardEvent): CommandId | null {
  // On a Mac, Alt changes the character: read the physical key for Alt chords.
  if (isMac && event.altKey && event.code.startsWith('Key')) {
    const key = event.code.slice(3).toLowerCase();
    const mod = event.metaKey || event.ctrlKey ? 'mod+' : '';
    return byChord.get(`${mod}alt+${event.shiftKey ? 'shift+' : ''}${key}`) ?? null;
  }
  for (const chord of chords(event)) {
    const id = byChord.get(chord);
    if (id) return id;
  }
  return null;
}

/** A command's first shortcut as the Mac writes it, or nothing when it has none. */
export function commandShortcut(id: CommandId): string | undefined {
  const keys = COMMANDS.find((c) => c.id === id)?.keys[0];
  return keys ? shortcutLabel(keys) : undefined;
}

/** `mod+shift+k` as the Mac writes it: ⇧⌘K. */
export function shortcutLabel(keys: string): string {
  const parts = keys.split('+');
  const key = parts.pop() ?? '';
  const symbols: Record<string, string> = {
    mod: isMac ? '⌘' : 'Ctrl+',
    ctrl: isMac ? '⌃' : 'Ctrl+',
    shift: isMac ? '⇧' : 'Shift+',
    alt: isMac ? '⌥' : 'Alt+',
  };
  const names: Record<string, string> = {
    up: '↑',
    down: '↓',
    left: '←',
    right: '→',
    tab: 'Tab',
    pageup: 'PgUp',
    pagedown: 'PgDn',
    backspace: '⌫',
    enter: '↩',
    ',': ',',
  };
  // The Mac's order (⌃⌥⇧⌘), or Ctrl+Alt+Shift elsewhere.
  const order = isMac ? ['ctrl', 'alt', 'shift', 'mod'] : ['ctrl', 'mod', 'alt', 'shift'];
  const mods = parts.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((m) => symbols[m] ?? m);
  return mods.join('') + (names[key] ?? key.toUpperCase());
}

const OPEN_FILE = 'ava:open-file';

/** Asks the open project to show a file in its Code tab (from the palette, say). */
export function requestOpenFile(path: string, line?: number) {
  window.dispatchEvent(new CustomEvent(OPEN_FILE, { detail: { path, line } }));
}

export function useOpenFileRequest(handler: (path: string, line?: number) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  const active = useContext(ActiveProject);
  useEffect(() => {
    if (!active) return undefined;
    const listener = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      if (typeof detail !== 'object' || detail === null || !('path' in detail) || typeof detail.path !== 'string')
        return;
      const line = 'line' in detail && typeof detail.line === 'number' ? detail.line : undefined;
      latest.current(detail.path, line);
    };
    window.addEventListener(OPEN_FILE, listener);
    return () => window.removeEventListener(OPEN_FILE, listener);
  }, [active]);
}
