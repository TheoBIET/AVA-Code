import { createContext, useContext, useEffect, useRef } from 'react';

import { isMac, isWindows } from './platform';
import { parseWhen, type WhenContext, whenHolds } from './when';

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
  | 'inbox'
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
  | 'popOutSession'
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
  | 'quickFix'
  | 'organizeImports'
  | 'fixAll'
  | 'nextConflict'
  | 'previousConflict'
  | 'acceptAllCurrent'
  | 'acceptAllIncoming'
  | 'openMergeEditor'
  | 'nextChange'
  | 'previousChange'
  | 'stageSelectedRanges'
  | 'blameLine'
  | 'toggleInlineBlame'
  | 'fileTimeline'
  | 'gitGraph'
  | 'toggleWordWrap'
  | 'toggleMinimap'
  | 'toggleStickyScroll'
  | 'reopenClosedEditor'
  | 'navigateBack'
  | 'openKeybindings'
  | 'openSnippets'
  | 'sendToClaude'
  | 'addToChat'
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
  | DesignCommandId
  | 'dictate'
  | 'splitRight'
  | 'splitDown'
  | 'showProblems'
  | 'toggleDiffSideBySide'
  | 'compareFileWith'
  | 'showTests'
  | 'testRunAll'
  | 'testRerunFailed'
  | 'testRunFile'
  | 'testDebugAtCursor'
  | 'testRunAtCursor'
  | 'showDebug'
  | 'debug.start'
  | 'debug.continue'
  | 'debug.stop'
  | 'debug.restart'
  | 'debug.stepOver'
  | 'debug.stepInto'
  | 'debug.stepOut'
  | 'debug.pause'
  | 'debug.toggleBreakpoint'
  | 'debug.editBreakpoint'
  | 'debug.console'
  | EditorCommandId;

/** The Design view's canvas: its tools, its zoom, Escape, and editing what is selected. */
export type DesignCommandId =
  | 'design.tool.move'
  | 'design.tool.hand'
  | 'design.tool.frame'
  | 'design.tool.section'
  | 'design.tool.comment'
  | 'design.tool.image'
  | 'design.zoomActual'
  | 'design.zoomFit'
  | 'design.zoomSelection'
  | 'design.zoomIn'
  | 'design.zoomOut'
  | 'design.escape'
  | 'design.undo'
  | 'design.redo'
  | 'design.copy'
  | 'design.paste'
  | 'design.pasteInPlace'
  | 'design.duplicate'
  | 'design.delete'
  | 'design.selectAll'
  | 'design.nudgeLeft'
  | 'design.nudgeRight'
  | 'design.nudgeUp'
  | 'design.nudgeDown'
  | 'design.nudgeLeftBig'
  | 'design.nudgeRightBig'
  | 'design.nudgeUpBig'
  | 'design.nudgeDownBig'
  | 'design.shortcuts'
  | 'design.rename'
  | 'design.bringToFront'
  | 'design.sendToBack';

/** Commands that act on the text of the focused editor: CodeMirror runs them (`lib/editorCommands.ts`). */
export type EditorCommandId =
  | 'editor.undo'
  | 'editor.redo'
  | 'editor.cursorUndo'
  | 'editor.cursorRedo'
  | 'editor.selectAll'
  | 'editor.toggleComment'
  | 'editor.addComment'
  | 'editor.removeComment'
  | 'editor.toggleBlockComment'
  | 'editor.copyLineUp'
  | 'editor.copyLineDown'
  | 'editor.moveLineUp'
  | 'editor.moveLineDown'
  | 'editor.deleteLine'
  | 'editor.insertLineAfter'
  | 'editor.insertLineBefore'
  | 'editor.addCursorAbove'
  | 'editor.addCursorBelow'
  | 'editor.addNextOccurrence'
  | 'editor.selectAllOccurrences'
  | 'editor.cursorsAtLineEnds'
  | 'editor.selectLine'
  | 'editor.expandSelection'
  | 'editor.jumpToBracket'
  | 'editor.selectToBracket'
  | 'editor.indent'
  | 'editor.outdent'
  | 'editor.reindent'
  | 'editor.fold'
  | 'editor.unfold'
  | 'editor.toggleFold'
  | 'editor.foldAll'
  | 'editor.unfoldAll'
  | 'editor.find'
  | 'editor.replace'
  | 'editor.findNext'
  | 'editor.findPrevious'
  | 'editor.goToLine'
  | 'editor.suggest'
  | 'editor.goToDefinition'
  | 'editor.goToDeclaration'
  | 'editor.goToTypeDefinition'
  | 'editor.goToImplementation'
  | 'editor.findReferences'
  | 'editor.peekDefinition'
  | 'editor.peekReferences'
  | 'editor.rename'
  | 'editor.signatureHelp'
  | 'editor.nextProblem'
  | 'editor.previousProblem'
  | 'editor.showProblems'
  | 'editor.inlineEdit'
  | 'editor.cursorWordLeft'
  | 'editor.cursorWordRight'
  | 'editor.cursorWordLeftSelect'
  | 'editor.cursorWordRightSelect'
  | 'editor.deleteWordLeft'
  | 'editor.deleteWordRight'
  | 'editor.deleteAllLeft'
  | 'editor.deleteAllRight'
  | 'editor.cursorTop'
  | 'editor.cursorBottom'
  | 'editor.cursorTopSelect'
  | 'editor.cursorBottomSelect'
  | 'editor.transposeLetters'
  | 'editor.joinLines'
  | 'editor.sortLinesAscending'
  | 'editor.sortLinesDescending'
  | 'editor.upperCase'
  | 'editor.lowerCase'
  | 'editor.trimWhitespace'
  | 'editor.duplicateSelection';

export type Command = {
  id: CommandId;
  label: string;
  group:
    | 'General'
    | 'Navigation'
    | 'Projects'
    | 'Views'
    | 'Files'
    | 'Editor'
    | 'Editing'
    | 'Testing'
    | 'Debug'
    | 'Appearance'
    | 'Design';
  /**
   * In the `mod+shift+k` form: `mod` is ⌘ on a Mac (Ctrl works too), `ctrl` is ⌃. Two presses in a row are two chords
   * with a space between them: `mod+; a`. keybindings.json changes them; this is what it leaves.
   */
  keys: string[];
  /** Left out of the palette. */
  hidden?: boolean;
  /** `editor`: runs on the focused editor's text, only while an editor has the focus. */
  scope?: 'editor';
  /** Where its default keys apply, as a VS Code `when` clause. */
  when?: string;
  /**
   * The key still does its own thing after the command runs: ⌘V on the canvas fires the page's `paste` event, which
   * carries a pasted image without asking for the clipboard.
   */
  native?: boolean;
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

/** The text editor's commands, VS Code's keys by default: CodeMirror runs them (`lib/editorCommands.ts`). */
const editing = (
  id: EditorCommandId,
  label: string,
  keys: string[],
  hidden = false,
  when = 'editorTextFocus',
): Command => ({ id, label, group: 'Editing', keys, scope: 'editor', hidden, when });

/**
 * Where the Design view's keys apply: its canvas and layers, or anywhere in the view (undo and redo). A card or dialog
 * over the canvas (`data-command-scope="designOverlay"`: the proof, the comment composer and thread, the shortcut sheet)
 * takes none of them but Escape: a key pressed there never edits what is behind it.
 */
export const DESIGN = 'designFocus && !inputFocus && !textSelected';
export const DESIGN_VIEW = 'designViewFocus && !inputFocus';
const DESIGN_ESCAPE = '(designFocus || designOverlayFocus) && !inputFocus && !textSelected';

/** The Design view's context keys, from the nearest command scope around the focus and whether it is in the view. */
export function designScopes(
  nearest: string | null,
  inView: boolean,
): { designFocus: boolean; designViewFocus: boolean; designOverlayFocus: boolean } {
  const overlay = nearest === 'designOverlay';
  return { designFocus: nearest === 'design', designViewFocus: inView && !overlay, designOverlayFocus: overlay };
}

/** The canvas's keys: before the global ones they shadow (the first binding that applies wins), only on the canvas. */
const DESIGN_COMMANDS: Command[] = [
  { id: 'design.tool.move', label: 'Design: move tool', group: 'Design', keys: ['v'], when: DESIGN },
  { id: 'design.tool.hand', label: 'Design: hand tool', group: 'Design', keys: ['h'], when: DESIGN },
  { id: 'design.tool.frame', label: 'Design: frame tool', group: 'Design', keys: ['f'], when: DESIGN },
  { id: 'design.tool.section', label: 'Design: section tool', group: 'Design', keys: ['s'], when: DESIGN },
  { id: 'design.tool.comment', label: 'Design: comment tool', group: 'Design', keys: ['c'], when: DESIGN },
  { id: 'design.tool.image', label: 'Design: image tool', group: 'Design', keys: ['i'], when: DESIGN },
  { id: 'design.zoomActual', label: 'Design: zoom to 100 %', group: 'Design', keys: ['shift+0'], when: DESIGN },
  { id: 'design.zoomFit', label: 'Design: zoom to fit', group: 'Design', keys: ['shift+1'], when: DESIGN },
  {
    id: 'design.zoomSelection',
    label: 'Design: zoom to the selection',
    group: 'Design',
    keys: ['shift+2'],
    when: DESIGN,
  },
  {
    id: 'design.zoomIn',
    label: 'Design: zoom in',
    group: 'Design',
    keys: ['mod+=', 'mod+shift+=', 'mod++', 'mod+shift++'],
    when: DESIGN,
  },
  { id: 'design.zoomOut', label: 'Design: zoom out', group: 'Design', keys: ['mod+-'], when: DESIGN },
  {
    id: 'design.escape',
    label: 'Design: back to the move tool, then deselect',
    group: 'Design',
    keys: ['escape'],
    when: DESIGN_ESCAPE,
    hidden: true,
  },
  { id: 'design.undo', label: 'Design: undo', group: 'Design', keys: ['mod+z'], when: DESIGN_VIEW },
  { id: 'design.redo', label: 'Design: redo', group: 'Design', keys: ['mod+shift+z'], when: DESIGN_VIEW },
  { id: 'design.copy', label: 'Design: copy', group: 'Design', keys: ['mod+c'], when: DESIGN },
  { id: 'design.paste', label: 'Design: paste', group: 'Design', keys: ['mod+v'], when: DESIGN, native: true },
  {
    id: 'design.pasteInPlace',
    label: 'Design: paste in place',
    group: 'Design',
    keys: ['mod+shift+v'],
    when: DESIGN,
    native: true,
  },
  { id: 'design.duplicate', label: 'Design: duplicate', group: 'Design', keys: ['mod+d'], when: DESIGN },
  { id: 'design.delete', label: 'Design: delete', group: 'Design', keys: ['backspace', 'delete'], when: DESIGN },
  { id: 'design.selectAll', label: 'Design: select all', group: 'Design', keys: ['mod+a'], when: DESIGN },
  { id: 'design.rename', label: 'Design: rename', group: 'Design', keys: ['mod+r'], when: DESIGN },
  { id: 'design.bringToFront', label: 'Design: bring to front', group: 'Design', keys: ['mod+alt+]'], when: DESIGN },
  { id: 'design.sendToBack', label: 'Design: send to back', group: 'Design', keys: ['mod+alt+['], when: DESIGN },
  ...nudges(),
  {
    id: 'design.shortcuts',
    label: 'Design: keyboard shortcuts',
    group: 'Design',
    keys: ['mod+/', 'shift+/'],
    when: DESIGN,
  },
];

/** The arrows move the selection 1 px, 10 px with ⇧. */
function nudges(): Command[] {
  const sides = [
    ['Left', 'left'],
    ['Right', 'right'],
    ['Up', 'up'],
    ['Down', 'down'],
  ] as const;
  return sides.flatMap(([name, key]): Command[] => [
    {
      id: `design.nudge${name}`,
      label: `Design: nudge ${key} 1 px`,
      group: 'Design',
      keys: [key],
      when: DESIGN,
      hidden: true,
    },
    {
      id: `design.nudge${name}Big`,
      label: `Design: nudge ${key} 10 px`,
      group: 'Design',
      keys: [`shift+${key}`],
      when: DESIGN,
      hidden: true,
    },
  ]);
}

const EDITOR_COMMANDS: Command[] = [
  editing('editor.undo', 'Undo', ['mod+z'], true),
  editing('editor.redo', 'Redo', ['mod+shift+z', 'mod+y'], true),
  editing('editor.cursorUndo', 'Undo the last cursor move', ['mod+u']),
  editing('editor.cursorRedo', 'Redo the last cursor move', ['mod+shift+u']),
  editing('editor.selectAll', 'Select all', ['mod+a'], true),
  editing('editor.toggleComment', 'Toggle line comment', ['mod+/']),
  editing('editor.addComment', 'Add line comment', []),
  editing('editor.removeComment', 'Remove line comment', []),
  editing('editor.toggleBlockComment', 'Toggle block comment', ['alt+shift+a']),
  editing('editor.copyLineUp', 'Copy line up', ['alt+shift+up']),
  editing('editor.copyLineDown', 'Copy line down', ['alt+shift+down']),
  editing('editor.moveLineUp', 'Move line up', ['alt+up']),
  editing('editor.moveLineDown', 'Move line down', ['alt+down']),
  editing('editor.deleteLine', 'Delete line', ['mod+shift+k']),
  editing('editor.insertLineAfter', 'Insert line below', ['mod+enter']),
  editing('editor.insertLineBefore', 'Insert line above', ['mod+shift+enter']),
  editing('editor.addCursorAbove', 'Add cursor above', ['mod+alt+up']),
  editing('editor.addCursorBelow', 'Add cursor below', ['mod+alt+down']),
  editing('editor.addNextOccurrence', 'Add selection to next find match', ['mod+d']),
  editing('editor.selectAllOccurrences', 'Select all occurrences of find match', ['mod+shift+l']),
  editing('editor.cursorsAtLineEnds', 'Add cursors to line ends', ['alt+shift+i']),
  editing('editor.selectLine', 'Expand line selection', ['mod+l']),
  editing('editor.expandSelection', 'Expand selection', ['mod+ctrl+shift+right', 'mod+i']),
  editing('editor.jumpToBracket', 'Go to bracket', []),
  editing('editor.selectToBracket', 'Select to bracket', []),
  editing('editor.indent', 'Indent line', ['mod+]']),
  editing('editor.outdent', 'Outdent line', ['mod+[']),
  editing('editor.reindent', 'Reindent selected lines', ['mod+alt+\\']),
  editing('editor.fold', 'Fold', ['mod+alt+[']),
  editing('editor.unfold', 'Unfold', ['mod+alt+]']),
  editing('editor.toggleFold', 'Toggle fold', []),
  editing('editor.foldAll', 'Fold all', ['ctrl+alt+[']),
  editing('editor.unfoldAll', 'Unfold all', ['ctrl+alt+]']),
  editing('editor.find', 'Find', ['mod+f'], false, 'editorFocus'),
  editing('editor.replace', 'Replace', ['mod+alt+f'], false, 'editorFocus'),
  editing('editor.findNext', 'Find next', ['mod+g', 'f3'], false, 'editorFocus'),
  editing('editor.findPrevious', 'Find previous', ['mod+shift+g', 'shift+f3'], false, 'editorFocus'),
  editing('editor.goToLine', 'Go to line…', ['ctrl+g', 'mod+alt+g']),
  editing('editor.suggest', 'Trigger suggest', ['ctrl+space']),
  editing('editor.goToDefinition', 'Go to definition', ['f12']),
  editing('editor.goToDeclaration', 'Go to declaration', []),
  editing('editor.goToTypeDefinition', 'Go to type definition', []),
  editing('editor.goToImplementation', 'Go to implementations', ['mod+f12']),
  editing('editor.findReferences', 'Find all references', ['shift+f12']),
  editing('editor.peekDefinition', 'Peek definition', ['alt+f12']),
  editing('editor.peekReferences', 'Peek references', []),
  editing('editor.rename', 'Rename symbol', ['f2']),
  editing('editor.signatureHelp', 'Trigger parameter hints', ['mod+shift+space']),
  editing('editor.nextProblem', 'Go to next problem', ['f8']),
  editing('editor.previousProblem', 'Go to previous problem', ['shift+f8']),
  editing('editor.showProblems', "List the file's problems", []),
  editing('editor.inlineEdit', 'Edit with AI (inline)', ['ctrl+k']),
  editing('editor.cursorWordLeft', 'Move cursor one word left', [isMac ? 'alt+left' : 'ctrl+left'], true),
  editing('editor.cursorWordRight', 'Move cursor one word right', [isMac ? 'alt+right' : 'ctrl+right'], true),
  editing('editor.cursorWordLeftSelect', 'Select one word left', [isMac ? 'alt+shift+left' : 'ctrl+shift+left'], true),
  editing(
    'editor.cursorWordRightSelect',
    'Select one word right',
    [isMac ? 'alt+shift+right' : 'ctrl+shift+right'],
    true,
  ),
  editing('editor.deleteWordLeft', 'Delete word left', [isMac ? 'alt+backspace' : 'ctrl+backspace'], true),
  editing('editor.deleteWordRight', 'Delete word right', [isMac ? 'alt+delete' : 'ctrl+delete'], true),
  editing('editor.deleteAllLeft', 'Delete to line start', isMac ? ['mod+backspace'] : [], true),
  editing('editor.deleteAllRight', 'Delete to line end', isMac ? ['mod+delete'] : [], true),
  editing('editor.cursorTop', 'Go to the top of the file', [isMac ? 'mod+up' : 'ctrl+home'], true),
  editing('editor.cursorBottom', 'Go to the end of the file', [isMac ? 'mod+down' : 'ctrl+end'], true),
  editing(
    'editor.cursorTopSelect',
    'Select to the top of the file',
    [isMac ? 'mod+shift+up' : 'ctrl+shift+home'],
    true,
  ),
  editing(
    'editor.cursorBottomSelect',
    'Select to the end of the file',
    [isMac ? 'mod+shift+down' : 'ctrl+shift+end'],
    true,
  ),
  editing('editor.transposeLetters', 'Transpose letters', isMac ? ['ctrl+t'] : []),
  editing('editor.joinLines', 'Join lines', ['ctrl+j']),
  editing('editor.sortLinesAscending', 'Sort lines ascending', []),
  editing('editor.sortLinesDescending', 'Sort lines descending', []),
  editing('editor.upperCase', 'Transform to uppercase', []),
  editing('editor.lowerCase', 'Transform to lowercase', []),
  editing('editor.trimWhitespace', 'Trim trailing whitespace', []),
  editing('editor.duplicateSelection', 'Duplicate selection', []),
];

export const COMMANDS: Command[] = [
  // First: the canvas's keys shadow global ones (⇧⌘V, ⌘+, ⌘−) on the canvas only, and the first binding that applies
  // wins.
  ...DESIGN_COMMANDS,
  { id: 'palette', label: 'Search everything', group: 'General', keys: ['mod+k'], hidden: true },
  { id: 'quickOpen', label: 'Go to file…', group: 'Files', keys: ['mod+p'] },
  { id: 'commands', label: 'Show all commands', group: 'General', keys: ['mod+shift+p'] },
  { id: 'home', label: 'Go to Home', group: 'General', keys: ['mod+shift+h'] },
  { id: 'inbox', label: 'Open the inbox: what needs you', group: 'General', keys: ['mod+shift+i'] },
  { id: 'settings', label: 'Open settings', group: 'General', keys: ['mod+,'] },
  { id: 'sendToClaude', label: 'Mention the selection in Claude Code', group: 'Editor', keys: ['mod+alt+k'] },
  // ⌘L is Cursor's, but here it expands the line selection, as in VS Code: keybindings.json can swap them.
  { id: 'addToChat', label: 'Add the selection to the chat', group: 'Editor', keys: ['mod+alt+l'] },
  { id: 'openKeybindings', label: 'Edit keyboard shortcuts (keybindings.json)', group: 'General', keys: [] },
  { id: 'openSnippets', label: 'Edit snippets', group: 'General', keys: [] },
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
  { id: 'popOutSession', label: 'Open the session in a new window', group: 'Files', keys: ['mod+shift+n'] },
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
  { id: 'quickFix', label: 'Quick fix and refactor…', group: 'Editor', keys: ['mod+.'] },
  { id: 'organizeImports', label: 'Organize imports', group: 'Editor', keys: ['alt+shift+o'] },
  { id: 'fixAll', label: 'Fix all auto-fixable problems', group: 'Editor', keys: [] },
  { id: 'nextConflict', label: 'Go to the next merge conflict', group: 'Editor', keys: ['alt+f7'] },
  { id: 'previousConflict', label: 'Go to the previous merge conflict', group: 'Editor', keys: ['alt+shift+f7'] },
  { id: 'acceptAllCurrent', label: 'Merge conflicts: accept all current', group: 'Editor', keys: [] },
  { id: 'acceptAllIncoming', label: 'Merge conflicts: accept all incoming', group: 'Editor', keys: [] },
  { id: 'openMergeEditor', label: 'Merge conflicts: open in the merge editor', group: 'Editor', keys: [] },
  { id: 'nextChange', label: 'Go to the next change', group: 'Editor', keys: ['alt+f5'] },
  { id: 'previousChange', label: 'Go to the previous change', group: 'Editor', keys: ['alt+shift+f5'] },
  { id: 'stageSelectedRanges', label: 'Git: stage the selected lines', group: 'Editor', keys: [] },
  { id: 'blameLine', label: 'Git: who changed this line (blame)', group: 'Editor', keys: [] },
  { id: 'toggleInlineBlame', label: 'Git: show or hide inline blame', group: 'Editor', keys: [] },
  { id: 'fileTimeline', label: "Git: the file's timeline", group: 'Files', keys: [] },
  { id: 'gitGraph', label: 'Git: the commit graph', group: 'Files', keys: [] },
  { id: 'toggleWordWrap', label: 'Turn word wrap on or off', group: 'Editor', keys: ['alt+z'] },
  { id: 'toggleMinimap', label: 'Show or hide the minimap', group: 'Editor', keys: [] },
  { id: 'toggleStickyScroll', label: 'Turn sticky scroll on or off', group: 'Editor', keys: [] },
  { id: 'reopenClosedEditor', label: 'Reopen closed tab', group: 'Editor', keys: ['mod+shift+t'] },
  { id: 'navigateBack', label: 'Go back', group: 'Editor', keys: ['ctrl+-'] },
  { id: 'openChanges', label: "Show the file's changes", group: 'Editor', keys: [] },
  { id: 'toggleDiffSideBySide', label: 'Diffs: inline or side by side', group: 'Editor', keys: [] },
  { id: 'compareFileWith', label: 'Compare the open file with…', group: 'Editor', keys: [] },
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
  { id: 'showProblems', label: "Show the project's problems", group: 'Files', keys: ['mod+shift+m'] },
  { id: 'showTests', label: 'Show tests', group: 'Testing', keys: [] },
  { id: 'testRunAll', label: 'Run all tests', group: 'Testing', keys: ['mod+; a'] },
  { id: 'testRerunFailed', label: 'Re-run failed tests', group: 'Testing', keys: ['mod+; e'] },
  { id: 'testRunFile', label: 'Run the tests in this file', group: 'Testing', keys: ['mod+; f'] },
  { id: 'testRunAtCursor', label: 'Run the test at the cursor', group: 'Testing', keys: ['mod+; c'] },
  { id: 'testDebugAtCursor', label: 'Debug the test at the cursor', group: 'Testing', keys: ['mod+; mod+c'] },
  // F5 starts debugging, or goes on once paused: `inDebugMode` and `debugState` are the debugger's context keys.
  { id: 'showDebug', label: 'Show Run and Debug', group: 'Debug', keys: [] },
  { id: 'debug.start', label: 'Start debugging', group: 'Debug', keys: ['f5'], when: '!inDebugMode' },
  { id: 'debug.continue', label: 'Continue', group: 'Debug', keys: ['f5'], when: "debugState == 'stopped'" },
  { id: 'debug.stop', label: 'Stop debugging', group: 'Debug', keys: ['shift+f5'], when: 'inDebugMode' },
  { id: 'debug.restart', label: 'Restart debugging', group: 'Debug', keys: ['mod+shift+f5'], when: 'inDebugMode' },
  { id: 'debug.stepOver', label: 'Step over', group: 'Debug', keys: ['f10'], when: "debugState == 'stopped'" },
  { id: 'debug.stepInto', label: 'Step into', group: 'Debug', keys: ['f11'], when: "debugState == 'stopped'" },
  { id: 'debug.stepOut', label: 'Step out', group: 'Debug', keys: ['shift+f11'], when: "debugState == 'stopped'" },
  { id: 'debug.pause', label: 'Pause', group: 'Debug', keys: ['f6'], when: "debugState == 'running'" },
  { id: 'debug.toggleBreakpoint', label: 'Toggle breakpoint', group: 'Debug', keys: ['f9'], when: 'editorTextFocus' },
  {
    id: 'debug.editBreakpoint',
    label: 'Edit the breakpoint (condition, hit count, log message)',
    group: 'Debug',
    keys: [],
  },
  { id: 'debug.console', label: 'Show or hide the Debug console', group: 'Debug', keys: ['mod+shift+y'] },
  ...EDITOR_COMMANDS,
];

const EVENT = 'ava:command';

const known = new Set<string>(COMMANDS.map((c) => c.id));
const isCommand = (value: unknown): value is CommandId => typeof value === 'string' && known.has(value);
const byId = new Map<string, Command>(COMMANDS.map((c) => [c.id, c]));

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

/** Every command run, wherever it comes from (the editor's commands listen so). */
export function onAnyCommand(handler: (id: CommandId) => void): () => void {
  const listener = (event: Event) => {
    if (event instanceof CustomEvent && isCommand(event.detail)) handler(event.detail);
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

/** The fields of a key press the shortcuts read. */
export type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** Modifiers, always in this order in a chord. */
const MODIFIERS = ['mod', 'ctrl', 'alt', 'shift'] as const;

/** Keys by `KeyboardEvent.key`, as chords write them. */
const KEYS: Record<string, string> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Tab: 'tab',
  ' ': 'space',
  '}': ']',
  '{': '[',
  '+': '+',
  _: '-',
  '|': '\\',
  '?': '/',
  ':': ';',
  '"': "'",
  '<': ',',
  '>': '.',
  '~': '`',
};

/** Whether keys typed in `el` are text: a field, a text area or something editable. */
export function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null;
}

/** Whether text is selected in the page: then ⌘C and friends are the browser's, not the Design view's. */
function hasTextSelected(): boolean {
  const selection = window.getSelection();
  return selection !== null && !selection.isCollapsed && selection.toString() !== '';
}

/** Physical keys by `KeyboardEvent.code`: ⌥ changes the character on a Mac, so ⌥ chords read the key itself. */
const CODES: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  Space: 'space',
};

/** Key names keybindings.json may use besides one character and F1 to F19, with their other spellings. */
const NAMES: Record<string, string> = {
  escape: 'escape',
  esc: 'escape',
  enter: 'enter',
  return: 'enter',
  space: 'space',
  tab: 'tab',
  backspace: 'backspace',
  delete: 'delete',
  del: 'delete',
  insert: 'insert',
  home: 'home',
  end: 'end',
  pageup: 'pageup',
  pagedown: 'pagedown',
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
};

/** VS Code's scan-code keys (`[Slash]`, `[KeyA]`), by name. */
function scanCode(name: string): string | null {
  const code = name.slice(1, -1);
  if (/^Key[A-Z]$/i.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/i.test(code)) return code.slice(5);
  const hit = Object.entries(CODES).find(([c]) => c.toLowerCase() === code.toLowerCase());
  if (hit) return hit[1];
  return NAMES[code.toLowerCase()] ?? null;
}

function keyName(raw: string): string | null {
  if (raw.startsWith('[') && raw.endsWith(']') && raw.length > 2) return scanCode(raw);
  if (raw.length === 1) return raw;
  if (/^f([1-9]|1\d)$/.test(raw)) return raw;
  return NAMES[raw] ?? null;
}

const ALIASES: Record<string, (typeof MODIFIERS)[number]> = {
  mod: 'mod',
  cmd: 'mod',
  command: 'mod',
  meta: 'mod',
  super: 'mod',
  win: 'mod',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  shift: 'shift',
};

function normalizeChord(chord: string): string | null {
  let rest = chord;
  let key: string;
  // `mod++`: the + key itself.
  if (rest.endsWith('++')) {
    key = '+';
    rest = rest.slice(0, -2);
  } else if (rest === '+') {
    key = '+';
    rest = '';
  } else {
    const at = rest.lastIndexOf('+');
    key = rest.slice(at + 1);
    rest = at < 0 ? '' : rest.slice(0, at);
  }
  const name = keyName(key);
  if (!name) return null;
  const mods = new Set<string>();
  for (const part of rest ? rest.split('+') : []) {
    const mod = ALIASES[part];
    if (!mod) return null;
    mods.add(mod);
  }
  return [...MODIFIERS.filter((m) => mods.has(m)), name].join('+');
}

/**
 * A key as keybindings.json may write it (`Cmd+Shift+T`, `option+z`, VS Code's `ctrl+k ctrl+c`) in this table's form
 * (`mod+shift+t`, two chords with a space between them), or null.
 */
export function normalizeKey(key: string): string | null {
  const chords = key
    .toLowerCase()
    .replace(/\s*\+\s*/g, '+')
    .trim()
    .split(/\s+/);
  if (chords.length === 0 || chords.length > 2 || chords[0] === '') return null;
  const out = chords.map(normalizeChord);
  return out.every((c) => c !== null) ? out.join(' ') : null;
}

/** The key pressed, without its modifiers, as chords write it; null for a modifier alone. */
function pressedKey(event: KeyPress): string | null {
  if (['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn', 'Dead'].includes(event.key)) return null;
  // On a Mac, ⌥ changes the character: read the physical key.
  if (isMac && event.altKey) {
    if (event.code.startsWith('Key')) return event.code.slice(3).toLowerCase();
    const physical = CODES[event.code];
    if (physical) return physical;
  }
  if (event.code.startsWith('Digit')) return event.code.slice(5);
  return KEYS[event.key] ?? event.key.toLowerCase();
}

/**
 * The chords a key press can stand for, the exact one first. On a Mac ⌘ is `mod` and ⌃ is `ctrl`, and Ctrl alone also
 * reads as `mod` (so ⌃⇧P opens the commands too); elsewhere Ctrl is both, `ctrl` first.
 */
export function pressChords(event: KeyPress): string[] {
  const key = pressedKey(event);
  if (!key) return [];
  const chord = (mods: string[]) => [...MODIFIERS.filter((m) => mods.includes(m)), key].join('+');
  const rest = [...(event.altKey ? ['alt'] : []), ...(event.shiftKey ? ['shift'] : [])];
  if (isMac) {
    const exact = chord([...(event.metaKey ? ['mod'] : []), ...(event.ctrlKey ? ['ctrl'] : []), ...rest]);
    return event.ctrlKey && !event.metaKey ? [exact, chord(['mod', ...rest])] : [exact];
  }
  if (event.ctrlKey) return [chord(['ctrl', ...rest]), chord(['mod', ...rest])];
  return [chord([...(event.metaKey ? ['mod'] : []), ...rest])];
}

/** A key given to a command: by default, or by keybindings.json. */
export type Binding = {
  key: string;
  command: CommandId;
  when?: string;
  /** From keybindings.json. */
  user: boolean;
};

const DEFAULT_KEYS = new Map(COMMANDS.map((c) => [c.id, [...c.keys]]));

function defaultBindings(): Binding[] {
  return COMMANDS.flatMap((c) =>
    (DEFAULT_KEYS.get(c.id) ?? []).map((key) => ({ key, command: c.id, when: c.when, user: false })),
  );
}

/** A command's keys before keybindings.json. */
export function defaultKeysOf(id: CommandId): readonly string[] {
  return DEFAULT_KEYS.get(id) ?? [];
}

/** Every binding, the one that wins first: keybindings.json's last entry, … its first, then the defaults in order. */
let bindings: Binding[] = defaultBindings();

export function allBindings(): readonly Binding[] {
  return bindings;
}

/** keybindings.json's commands may be AVA's ids or VS Code's: VS Code's are read through this table. */
let commandAliases: Record<string, CommandId> = {};

export function setCommandAliases(aliases: Record<string, CommandId>) {
  commandAliases = aliases;
}

/** An id as keybindings.json writes it, as one of AVA's commands. */
export function resolveCommandId(id: string): CommandId | null {
  if (isCommand(id)) return id;
  return commandAliases[id] ?? null;
}

const scopeOf = (id: CommandId) => byId.get(id)?.scope ?? 'app';

/** Each command's keys, from the bindings: a key another command took without a `when` is no longer its own. */
function refreshKeys() {
  const taken = new Map<string, CommandId>();
  const keys = new Map<CommandId, string[]>();
  for (const b of bindings) {
    const slot = `${scopeOf(b.command)} ${b.key}`;
    const owner = taken.get(slot);
    if (owner && owner !== b.command) continue;
    const list = keys.get(b.command) ?? [];
    if (!list.includes(b.key)) list.push(b.key);
    keys.set(b.command, list);
    if (!b.when) taken.set(slot, b.command);
  }
  for (const command of COMMANDS) command.keys = keys.get(command.id) ?? [];
}

/**
 * keybindings.json applied over the defaults, as VS Code reads it: `{ key, command, when }` gives the command that key
 * (the last entry wins over earlier ones and over the defaults; `when` says where), `-command` takes a key away (every
 * key without one). Returns what could not be read.
 */
export function applyKeybindings(entries: unknown[]): string[] {
  // Lowest first while building: the defaults, the last in the table lowest, then the file's entries in order.
  let list: Binding[] = defaultBindings().reverse();
  const problems: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !('command' in entry) || typeof entry.command !== 'string') {
      problems.push('An entry without "command".');
      continue;
    }
    const remove = entry.command.startsWith('-');
    const raw = remove ? entry.command.slice(1) : entry.command;
    const id = resolveCommandId(raw);
    if (!id) {
      problems.push(`No command "${raw}".`);
      continue;
    }
    const rawKey = 'key' in entry && typeof entry.key === 'string' ? entry.key : null;
    const key = rawKey === null ? null : normalizeKey(rawKey);
    if (rawKey !== null && key === null) {
      problems.push(`"${rawKey}" is not a key: write it like "mod+shift+t".`);
      continue;
    }
    const when = 'when' in entry && typeof entry.when === 'string' && entry.when.trim() ? entry.when.trim() : undefined;
    if (when && !parseWhen(when)) problems.push(`${raw}: "${when}" is not a when clause AVA can read.`);
    if (remove) {
      list = list.filter((b) => b.command !== id || (key !== null && b.key !== key));
      continue;
    }
    if (!key) {
      problems.push(`${raw}: a "key" is missing.`);
      continue;
    }
    list.push({ key, command: id, when, user: true });
  }
  bindings = list.reverse();
  refreshKeys();
  return problems;
}

/** Two commands on the same key, both able to run at once: the same place (app or editor) and the same `when`. */
export function conflictsOf(id: CommandId): { key: string; others: CommandId[] }[] {
  const mine = bindings.filter((b) => b.command === id);
  return mine
    .map((b) => ({
      key: b.key,
      others: [
        ...new Set(
          bindings
            .filter(
              (o) =>
                o.command !== id &&
                o.key === b.key &&
                scopeOf(o.command) === scopeOf(id) &&
                (o.when ?? '') === (b.when ?? ''),
            )
            .map((o) => o.command),
        ),
      ],
    }))
    .filter((c) => c.others.length > 0);
}

/** What the editor under a key press offers: its context keys, and running its commands. */
export type EditorTarget = { context: WhenContext; run: (id: CommandId) => boolean };

let editorAt: (target: Element | null) => EditorTarget | null = () => null;

/** Context keys that do not depend on where a key was pressed: the debugger's (`lib/debug.ts`). */
let globalContext: () => WhenContext = () => ({});

export function setGlobalContext(read: () => WhenContext) {
  globalContext = read;
}

/** `lib/editorCommands.ts` says how to find the editor under a key press. */
export function setEditorTarget(find: (target: Element | null) => EditorTarget | null) {
  editorAt = find;
}

/** The context keys of `when` clauses where a key was pressed. */
function contextAt(target: Element | null, editor: EditorTarget | null): WhenContext {
  // Any editable element counts, a text node of the Design view (`plaintext-only`) too.
  const field = isTextField(target);
  return {
    isMac,
    isLinux: !isMac && !isWindows,
    isWindows,
    inputFocus: field,
    textInputFocus: field,
    terminalFocus: Boolean(target?.closest('.xterm')),
    terminalTextSelected: false,
    richTextFocus: Boolean(target?.closest('.ProseMirror')),
    ...designScopes(
      target?.closest('[data-command-scope]')?.getAttribute('data-command-scope') ?? null,
      Boolean(target?.closest('[data-command-scope="designView"]')),
    ),
    textSelected: hasTextSelected(),
    explorerViewletFocus: Boolean(target?.closest('[data-explorer]')),
    sideBarFocus: Boolean(target?.closest('[data-explorer]')),
    filesExplorerFocus: Boolean(target?.closest('[data-explorer]')),
    editorFocus: false,
    editorTextFocus: false,
    ...globalContext(),
    ...editor?.context,
  };
}

const hasModifier = (key: string) => /^(mod|ctrl|alt)\+/.test(key) || /^f\d/.test(key.split('+').pop() ?? '');

/** The binding a chord runs where it was pressed, if any: the first that applies wins. */
function bindingFor(chords: string[], context: WhenContext, editor: boolean): Binding | null {
  for (const chord of chords) {
    for (const b of bindings) {
      if (b.key !== chord) continue;
      if (scopeOf(b.command) === 'editor' && !editor) continue;
      // Typing in a field keeps plain keys: a binding without a modifier needs a `when` that says so.
      if (!b.when && !hasModifier(b.key) && context.inputFocus && !editor) continue;
      if (whenHolds(b.when, context)) return b;
    }
  }
  return null;
}

/** Whether a chord starts a two-chord binding that applies here. */
function startsSequence(chords: string[], context: WhenContext, editor: boolean): string | null {
  for (const chord of chords) {
    const hit = bindings.some(
      (b) => b.key.startsWith(`${chord} `) && (scopeOf(b.command) !== 'editor' || editor) && whenHolds(b.when, context),
    );
    if (hit) return chord;
  }
  return null;
}

/** The first chord of a two-chord binding, waiting for the second one. */
let pending: { chord: string; timer: number } | null = null;

function run(binding: Binding, editor: EditorTarget | null): boolean {
  if (scopeOf(binding.command) === 'editor') return editor?.run(binding.command) ?? false;
  runCommand(binding.command);
  return true;
}

/**
 * Runs the command of each key press, in the whole window, editors included: CodeMirror keeps only the keys no
 * command takes (typing, arrows), so every shortcut can be changed in keybindings.json. In rich text ⌘B stays bold;
 * fields keep their plain keys.
 */
export function useShortcuts() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const chords = pressChords(event);
      if (chords.length === 0) return;
      const target = event.target instanceof Element ? event.target : null;
      const editor = editorAt(target);
      const context = contextAt(target, editor);
      if (pending) {
        const first = pending.chord;
        window.clearTimeout(pending.timer);
        pending = null;
        const second = bindingFor(
          chords.map((c) => `${first} ${c}`),
          context,
          Boolean(editor),
        );
        if (second) {
          event.preventDefault();
          run(second, editor);
          return;
        }
      }
      const prefix = startsSequence(chords, context, Boolean(editor));
      const binding = bindingFor(chords, context, Boolean(editor));
      if (prefix) {
        event.preventDefault();
        // Alone, the first chord still runs its own command once the wait is over.
        pending = {
          chord: prefix,
          timer: window.setTimeout(() => {
            pending = null;
            if (binding) run(binding, editorAt(target));
          }, 900),
        };
        return;
      }
      if (!binding) return;
      // Holding the dictation keys talks: their repeats are not new presses.
      if (event.repeat && binding.command === 'dictate') {
        event.preventDefault();
        return;
      }
      if (binding.command === 'toggleExplorer' && context.richTextFocus) return;
      if (run(binding, editor) && !byId.get(binding.command)?.native) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

/**
 * A key CodeMirror would handle itself (moving the cursor, say) that a command of the editor or of keybindings.json
 * takes instead: runs it, and says so. CodeMirror's own keymap asks this first.
 */
export function runChordIn(chord: string, target: Element): boolean {
  const editor = editorAt(target);
  const binding = bindingFor([chord], contextAt(target, editor), Boolean(editor));
  if (!binding || (!binding.user && scopeOf(binding.command) !== 'editor')) return false;
  return run(binding, editor);
}

/** The command a key press runs, if any, outside an editor (or in one, with its context). */
export function commandFor(event: KeyPress, context: WhenContext = {}, editor = false): CommandId | null {
  return bindingFor(pressChords(event), context, editor)?.command ?? null;
}

/** A command's first shortcut as the Mac writes it, or nothing when it has none. */
export function commandShortcut(id: CommandId): string | undefined {
  const keys = COMMANDS.find((c) => c.id === id)?.keys[0];
  return keys ? shortcutLabel(keys) : undefined;
}

/** `mod+shift+k` as the Mac writes it: ⇧⌘K; two chords with a space between them: `⌘K ⌘C`. */
export function shortcutLabel(keys: string): string {
  return keys.split(' ').map(chordLabel).join(' ');
}

function chordLabel(chord: string): string {
  const plus = chord.endsWith('++') || chord === '+';
  const parts = (plus ? chord.slice(0, -1) : chord).split('+').filter(Boolean);
  const key = plus ? '+' : (parts.pop() ?? '');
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
    home: 'Home',
    end: 'End',
    backspace: '⌫',
    delete: isMac ? '⌦' : 'Del',
    enter: '↩',
    escape: 'Esc',
    space: 'Space',
    insert: 'Ins',
    ',': ',',
  };
  // The Mac's order (⌃⌥⇧⌘), or Ctrl+Alt+Shift elsewhere.
  const order = isMac ? ['ctrl', 'alt', 'shift', 'mod'] : ['ctrl', 'mod', 'alt', 'shift'];
  const mods = new Set(parts.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((m) => symbols[m] ?? m));
  return [...mods].join('') + (names[key] ?? key.toUpperCase());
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
