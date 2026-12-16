import { type CommandId, normalizeKey, resolveCommandId, setCommandAliases } from './commands';

/**
 * VS Code's command ids, as keybindings.json files from VS Code and Cursor write them, by AVA's command: the most
 * used ones. keybindings.json accepts either id; "Import from VS Code" writes AVA's.
 */
export const VSCODE_COMMANDS: Record<string, CommandId> = {
  // Workbench.
  'workbench.action.quickOpen': 'quickOpen',
  'workbench.action.showCommands': 'commands',
  'workbench.action.openSettings': 'settings',
  'workbench.action.openSettings2': 'settings',
  'workbench.action.openSettingsJson': 'settings',
  'workbench.action.openGlobalSettings': 'settings',
  'workbench.action.openGlobalKeybindings': 'openKeybindings',
  'workbench.action.openGlobalKeybindingsFile': 'openKeybindings',
  'workbench.action.openSnippets': 'openSnippets',
  'workbench.action.files.save': 'save',
  'workbench.action.files.saveAll': 'saveAll',
  'workbench.action.files.revert': 'revertFile',
  'workbench.action.closeActiveEditor': 'closeEditor',
  'workbench.action.closeAllEditors': 'closeAllEditors',
  'workbench.action.closeEditorsInGroup': 'closeAllEditors',
  'workbench.action.closeAllGroups': 'closeAllEditors',
  'workbench.action.reopenClosedEditor': 'reopenClosedEditor',
  'workbench.action.nextEditor': 'nextEditor',
  'workbench.action.nextEditorInGroup': 'nextEditor',
  'workbench.action.openNextRecentlyUsedEditor': 'nextEditor',
  'workbench.action.previousEditor': 'previousEditor',
  'workbench.action.previousEditorInGroup': 'previousEditor',
  'workbench.action.openPreviousRecentlyUsedEditor': 'previousEditor',
  'workbench.action.keepEditor': 'pinEditor',
  'workbench.action.pinEditor': 'pinEditor',
  'workbench.action.unpinEditor': 'pinEditor',
  'workbench.action.splitEditor': 'splitRight',
  'workbench.action.splitEditorRight': 'splitRight',
  'workbench.action.splitEditorDown': 'splitDown',
  'workbench.action.splitEditorOrthogonal': 'splitDown',
  'workbench.action.navigateBack': 'navigateBack',
  'workbench.action.navigateForward': 'navigateForward',
  'workbench.action.gotoSymbol': 'goToSymbol',
  'workbench.action.showAllSymbols': 'goToWorkspaceSymbol',
  'workbench.action.gotoLine': 'editor.goToLine',
  'workbench.action.toggleSidebarVisibility': 'toggleExplorer',
  'workbench.action.toggleAuxiliaryBar': 'toggleExplorer',
  'workbench.action.toggleActivityBarVisibility': 'toggleProjects',
  'workbench.action.togglePanel': 'togglePanel',
  'workbench.action.terminal.toggleTerminal': 'togglePanel',
  'workbench.action.terminal.focus': 'togglePanel',
  'workbench.action.terminal.new': 'newPanelTerminal',
  'workbench.action.terminal.newInActiveWorkspace': 'newPanelTerminal',
  'workbench.action.createTerminalEditor': 'newTerminal',
  'workbench.action.terminal.clear': 'clearTerminal',
  'workbench.action.terminal.focusFind': 'findInTerminal',
  'workbench.view.explorer': 'showFiles',
  'workbench.files.action.focusFilesExplorer': 'showFiles',
  'workbench.files.action.showActiveFileInExplorer': 'revealInExplorer',
  revealInExplorer: 'revealInExplorer',
  'workbench.view.scm': 'showChanges',
  'workbench.scm.focus': 'showChanges',
  'workbench.view.search': 'search',
  'workbench.action.findInFiles': 'search',
  'workbench.action.replaceInFiles': 'search',
  'workbench.view.testing.focus': 'showTests',
  'workbench.action.zoomIn': 'zoomIn',
  'workbench.action.zoomOut': 'zoomOut',
  'workbench.action.zoomReset': 'zoomReset',
  'editor.action.fontZoomIn': 'zoomIn',
  'editor.action.fontZoomOut': 'zoomOut',
  'editor.action.fontZoomReset': 'zoomReset',
  'workbench.action.tasks.runTask': 'runTask',
  'workbench.action.tasks.build': 'runTask',
  'workbench.action.tasks.test': 'testRunAll',
  'markdown.showPreview': 'markdownPreview',
  'markdown.showPreviewToSide': 'markdownPreview',
  'markdown.showSource': 'markdownPreview',
  // Git.
  'git.commit': 'gitCommit',
  'git.commitAll': 'gitCommit',
  'git.commitStaged': 'gitCommit',
  'git.checkout': 'gitSwitchBranch',
  'git.branch': 'gitSwitchBranch',
  'git.sync': 'gitSync',
  'git.pull': 'gitPull',
  'git.push': 'gitPush',
  'git.fetch': 'gitFetch',
  'git.openChange': 'openChanges',
  'toggle.diff.renderSideBySide': 'toggleDiffSideBySide',
  'workbench.files.action.compareFileWith': 'compareFileWith',
  // Testing.
  'testing.runAll': 'testRunAll',
  'testing.reRunFailTests': 'testRerunFailed',
  'testing.reRunLastRun': 'testRerunFailed',
  'testing.runCurrentFile': 'testRunFile',
  'testing.runAtCursor': 'testRunAtCursor',
  'testing.debugAtCursor': 'testDebugAtCursor',
  // Debugging.
  'workbench.action.debug.start': 'debug.start',
  'workbench.action.debug.run': 'debug.start',
  'workbench.action.debug.continue': 'debug.continue',
  'workbench.action.debug.stop': 'debug.stop',
  'workbench.action.debug.restart': 'debug.restart',
  'workbench.action.debug.stepOver': 'debug.stepOver',
  'workbench.action.debug.stepInto': 'debug.stepInto',
  'workbench.action.debug.stepOut': 'debug.stepOut',
  'workbench.action.debug.pause': 'debug.pause',
  'editor.debug.action.toggleBreakpoint': 'debug.toggleBreakpoint',
  'editor.debug.action.conditionalBreakpoint': 'debug.editBreakpoint',
  'workbench.debug.action.toggleRepl': 'debug.console',
  'workbench.view.debug': 'showDebug',
  // Language features.
  'editor.action.formatDocument': 'formatDocument',
  'editor.action.formatDocument.none': 'formatDocument',
  'editor.action.quickFix': 'quickFix',
  'editor.action.refactor': 'quickFix',
  'editor.action.sourceAction': 'quickFix',
  'editor.action.organizeImports': 'organizeImports',
  'editor.action.fixAll': 'fixAll',
  'editor.action.toggleWordWrap': 'toggleWordWrap',
  'editor.action.toggleMinimap': 'toggleMinimap',
  'editor.action.toggleStickyScroll': 'toggleStickyScroll',
  'editor.action.peekDefinition': 'editor.peekDefinition',
  'merge-conflict.next': 'nextConflict',
  'merge-conflict.previous': 'previousConflict',
  'merge-conflict.accept.all-current': 'acceptAllCurrent',
  'merge-conflict.accept.all-incoming': 'acceptAllIncoming',
  'editor.action.revealDefinition': 'editor.goToDefinition',
  'editor.action.goToDeclaration': 'editor.goToDeclaration',
  'editor.action.revealDeclaration': 'editor.goToDeclaration',
  'editor.action.goToTypeDefinition': 'editor.goToTypeDefinition',
  'editor.action.goToImplementation': 'editor.goToImplementation',
  'editor.action.goToReferences': 'editor.findReferences',
  'editor.action.referenceSearch.trigger': 'editor.peekReferences',
  'references-view.findReferences': 'editor.findReferences',
  'editor.action.rename': 'editor.rename',
  'editor.action.triggerSuggest': 'editor.suggest',
  'editor.action.triggerParameterHints': 'editor.signatureHelp',
  'editor.action.marker.next': 'editor.nextProblem',
  'editor.action.marker.nextInFiles': 'editor.nextProblem',
  'editor.action.marker.prev': 'editor.previousProblem',
  'editor.action.marker.prevInFiles': 'editor.previousProblem',
  'workbench.actions.view.problems': 'showProblems',
  'workbench.action.problems.focus': 'showProblems',
  // AI: Ctrl+K in AVA, ⌘K in Cursor, inline chat in VS Code.
  'inlineChat.start': 'editor.inlineEdit',
  'aipopup.action.modal.generate': 'editor.inlineEdit',
  'cursorai.action.generateInTerminal': 'editor.inlineEdit',
  // Editing.
  undo: 'editor.undo',
  redo: 'editor.redo',
  cursorUndo: 'editor.cursorUndo',
  cursorRedo: 'editor.cursorRedo',
  'editor.action.selectAll': 'editor.selectAll',
  'editor.action.commentLine': 'editor.toggleComment',
  'editor.action.addCommentLine': 'editor.addComment',
  'editor.action.removeCommentLine': 'editor.removeComment',
  'editor.action.blockComment': 'editor.toggleBlockComment',
  'editor.action.copyLinesUpAction': 'editor.copyLineUp',
  'editor.action.copyLinesDownAction': 'editor.copyLineDown',
  'editor.action.moveLinesUpAction': 'editor.moveLineUp',
  'editor.action.moveLinesDownAction': 'editor.moveLineDown',
  'editor.action.deleteLines': 'editor.deleteLine',
  'editor.action.insertLineAfter': 'editor.insertLineAfter',
  'editor.action.insertLineBefore': 'editor.insertLineBefore',
  'editor.action.insertCursorAbove': 'editor.addCursorAbove',
  'editor.action.insertCursorBelow': 'editor.addCursorBelow',
  'editor.action.addSelectionToNextFindMatch': 'editor.addNextOccurrence',
  'editor.action.selectHighlights': 'editor.selectAllOccurrences',
  'editor.action.changeAll': 'editor.selectAllOccurrences',
  'editor.action.insertCursorAtEndOfEachLineSelected': 'editor.cursorsAtLineEnds',
  expandLineSelection: 'editor.selectLine',
  'editor.action.smartSelect.expand': 'editor.expandSelection',
  'editor.action.smartSelect.grow': 'editor.expandSelection',
  'editor.action.jumpToBracket': 'editor.jumpToBracket',
  'editor.action.selectToBracket': 'editor.selectToBracket',
  'editor.action.indentLines': 'editor.indent',
  'editor.action.outdentLines': 'editor.outdent',
  'editor.action.reindentselectedlines': 'editor.reindent',
  'editor.action.reindentlines': 'editor.reindent',
  'editor.fold': 'editor.fold',
  'editor.unfold': 'editor.unfold',
  'editor.toggleFold': 'editor.toggleFold',
  'editor.foldAll': 'editor.foldAll',
  'editor.unfoldAll': 'editor.unfoldAll',
  'actions.find': 'editor.find',
  'editor.action.startFindReplaceAction': 'editor.replace',
  'editor.action.nextMatchFindAction': 'editor.findNext',
  'editor.action.previousMatchFindAction': 'editor.findPrevious',
  cursorWordLeft: 'editor.cursorWordLeft',
  cursorWordStartLeft: 'editor.cursorWordLeft',
  cursorWordRight: 'editor.cursorWordRight',
  cursorWordEndRight: 'editor.cursorWordRight',
  cursorWordLeftSelect: 'editor.cursorWordLeftSelect',
  cursorWordStartLeftSelect: 'editor.cursorWordLeftSelect',
  cursorWordRightSelect: 'editor.cursorWordRightSelect',
  cursorWordEndRightSelect: 'editor.cursorWordRightSelect',
  deleteWordLeft: 'editor.deleteWordLeft',
  deleteWordRight: 'editor.deleteWordRight',
  deleteAllLeft: 'editor.deleteAllLeft',
  deleteAllRight: 'editor.deleteAllRight',
  cursorTop: 'editor.cursorTop',
  cursorBottom: 'editor.cursorBottom',
  cursorTopSelect: 'editor.cursorTopSelect',
  cursorBottomSelect: 'editor.cursorBottomSelect',
  'editor.action.transposeLetters': 'editor.transposeLetters',
  'editor.action.joinLines': 'editor.joinLines',
  'editor.action.sortLinesAscending': 'editor.sortLinesAscending',
  'editor.action.sortLinesDescending': 'editor.sortLinesDescending',
  'editor.action.transformToUppercase': 'editor.upperCase',
  'editor.action.transformToLowercase': 'editor.lowerCase',
  'editor.action.trimTrailingWhitespace': 'editor.trimWhitespace',
  'editor.action.duplicateSelection': 'editor.duplicateSelection',
};

/** Commands macOS or the web view already does: an import neither keeps nor reports them. */
const NATIVE = new Set([
  'editor.action.clipboardCopyAction',
  'editor.action.clipboardCutAction',
  'editor.action.clipboardPasteAction',
  'editor.action.webvieweditor.copy',
  'workbench.action.quit',
  'workbench.action.minimizeWindow',
  'workbench.action.toggleFullScreen',
  'workbench.action.closeWindow',
  'workbench.action.newWindow',
  'workbench.action.reloadWindow',
]);

setCommandAliases(VSCODE_COMMANDS);

export type ImportReport = {
  /** The entries as AVA's keybindings.json writes them. */
  entries: Record<string, unknown>[];
  /** VS Code's commands AVA has no equivalent of, each once, in the file's order. */
  unmapped: string[];
  /** Keys AVA cannot read. */
  badKeys: string[];
};

/**
 * VS Code's (or Cursor's) keybindings.json in AVA's terms: the command ids are AVA's, the keys AVA's form, `when` and
 * `args` kept. What has no equivalent is reported, not written.
 */
export function importVsCodeKeybindings(entries: unknown[]): ImportReport {
  const out: Record<string, unknown>[] = [];
  const unmapped: string[] = [];
  const badKeys: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !('command' in entry) || typeof entry.command !== 'string') continue;
    const remove = entry.command.startsWith('-');
    const raw = remove ? entry.command.slice(1) : entry.command;
    if (NATIVE.has(raw)) continue;
    const id = resolveCommandId(raw);
    if (!id) {
      if (!unmapped.includes(raw)) unmapped.push(raw);
      continue;
    }
    const rawKey = 'key' in entry && typeof entry.key === 'string' ? entry.key : null;
    const key = rawKey === null ? null : normalizeKey(rawKey);
    if (rawKey !== null && key === null) {
      badKeys.push(rawKey);
      continue;
    }
    const next: Record<string, unknown> = {};
    if (key) next.key = key;
    next.command = remove ? `-${id}` : id;
    if ('when' in entry && typeof entry.when === 'string' && entry.when.trim()) next.when = entry.when;
    if ('args' in entry && entry.args !== undefined) next.args = entry.args;
    out.push(next);
  }
  return { entries: out, unmapped, badKeys };
}

/** The file's entries plus the imported ones, those already there once. */
export function mergeKeybindings(current: unknown[], imported: Record<string, unknown>[]): unknown[] {
  const seen = new Set(current.map((e) => JSON.stringify(e)));
  return [...current, ...imported.filter((e) => !seen.has(JSON.stringify(e)))];
}
