import { closeCompletion, startCompletion } from '@codemirror/autocomplete';
import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  cursorDocEnd,
  cursorDocStart,
  cursorGroupLeft,
  cursorGroupRight,
  cursorMatchingBracket,
  defaultKeymap,
  deleteGroupBackward,
  deleteGroupForward,
  deleteLine,
  deleteLineBoundaryBackward,
  deleteLineBoundaryForward,
  historyKeymap,
  indentLess,
  indentMore,
  indentSelection,
  indentWithTab,
  insertBlankLine,
  lineComment,
  lineUncomment,
  moveLineDown,
  moveLineUp,
  redo,
  redoSelection,
  selectAll,
  selectDocEnd,
  selectDocStart,
  selectGroupLeft,
  selectGroupRight,
  selectLine,
  selectMatchingBracket,
  selectParentSyntax,
  toggleBlockComment,
  toggleComment,
  transposeChars,
  undo,
  undoSelection,
} from '@codemirror/commands';
import { foldAll, foldCode, foldKeymap, toggleFold, unfoldAll, unfoldCode } from '@codemirror/language';
import { lintKeymap, nextDiagnostic, openLintPanel, previousDiagnostic } from '@codemirror/lint';
import {
  findReferences,
  jumpToDeclaration,
  jumpToDefinition,
  jumpToImplementation,
  jumpToTypeDefinition,
  renameSymbol,
  showSignatureHelp,
} from '@codemirror/lsp-client';
import {
  findNext,
  findPrevious,
  gotoLine,
  openSearchPanel,
  searchKeymap,
  selectNextOccurrence,
  selectSelectionMatches,
} from '@codemirror/search';
import { EditorSelection, type Extension } from '@codemirror/state';
import { type Command as CmCommand, EditorView, type KeyBinding, keymap } from '@codemirror/view';

import {
  type CommandId,
  COMMANDS,
  defaultKeysOf,
  type EditorCommandId,
  onAnyCommand,
  runChordIn,
  setEditorTarget,
} from './commands';
import { peekDefinition, peekReferences } from './peek';
import { isMac } from './platform';
import { focusedEditor } from './symbols';

/** What the editor knows of a view that CodeMirror does not: its file and its Ctrl+K. */
type ViewInfo = { path: string; inlineEdit: (view: EditorView) => boolean };

const views = new WeakMap<EditorView, ViewInfo>();

/** CodeEditor says which file a view shows, for `when` clauses (`resourceExtname`) and Ctrl+K. */
export function registerEditor(view: EditorView, info: ViewInfo) {
  views.set(view, info);
}

/** The file a view shows, from the project's folder. */
export function editorPath(view: EditorView): string | null {
  return views.get(view)?.path ?? null;
}

/** Each line of the selection a cursor at its end, as VS Code's ⌥⇧I. */
const cursorsAtLineEnds: CmCommand = (view) => {
  const { state } = view;
  const ranges = state.selection.ranges.flatMap((range) => {
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.to).number;
    if (first === last) return [EditorSelection.cursor(state.doc.line(first).to)];
    return Array.from({ length: last - first + 1 }, (_, i) => EditorSelection.cursor(state.doc.line(first + i).to));
  });
  view.dispatch({ selection: EditorSelection.create(ranges), scrollIntoView: true });
  return true;
};

/** A line above each cursor, indented as the cursor's line. */
const insertLineBefore: CmCommand = (view) => {
  if (view.state.readOnly) return false;
  const changes = view.state.changeByRange((range) => {
    const line = view.state.doc.lineAt(range.head);
    const indent = /^\s*/.exec(line.text)?.[0] ?? '';
    return {
      changes: { from: line.from, insert: `${indent}\n` },
      range: EditorSelection.cursor(line.from + indent.length),
    };
  });
  view.dispatch(changes, { scrollIntoView: true, userEvent: 'input' });
  return true;
};

/** The next line joined to each cursor's, with one space between them. */
const joinLines: CmCommand = (view) => {
  if (view.state.readOnly) return false;
  const { doc } = view.state;
  const changes = view.state.changeByRange((range) => {
    const first = doc.lineAt(range.from);
    const last = doc.lineAt(range.to);
    const end = last.number === first.number ? Math.min(first.number + 1, doc.lines) : last.number;
    const parts = [];
    for (let n = first.number; n < end; n += 1) {
      const line = doc.line(n);
      const next = doc.line(n + 1);
      const lead = /^\s*/.exec(next.text)?.[0].length ?? 0;
      parts.push({ from: line.to, to: next.from + lead, insert: ' ' });
    }
    return { changes: parts, range };
  });
  view.dispatch(changes, { userEvent: 'input' });
  return true;
};

/** The selected lines (every line without a selection) sorted. */
const sortLines =
  (descending: boolean): CmCommand =>
  (view) => {
    if (view.state.readOnly) return false;
    const { doc, selection } = view.state;
    const main = selection.main;
    const from = main.empty ? 1 : doc.lineAt(main.from).number;
    const to = main.empty ? doc.lines : doc.lineAt(main.to).number;
    const lines = Array.from({ length: to - from + 1 }, (_, i) => doc.line(from + i).text);
    const sorted = [...lines].sort((a, b) => a.localeCompare(b));
    if (descending) sorted.reverse();
    view.dispatch({
      changes: { from: doc.line(from).from, to: doc.line(to).to, insert: sorted.join('\n') },
      userEvent: 'input',
    });
    return true;
  };

/** Each selection (the word at each cursor) in upper or lower case. */
const changeCase =
  (upper: boolean): CmCommand =>
  (view) => {
    if (view.state.readOnly) return false;
    const changes = view.state.changeByRange((range) => {
      const target = range.empty ? (view.state.wordAt(range.head) ?? range) : range;
      const text = view.state.sliceDoc(target.from, target.to);
      return {
        changes: { from: target.from, to: target.to, insert: upper ? text.toUpperCase() : text.toLowerCase() },
        range,
      };
    });
    view.dispatch(changes, { userEvent: 'input' });
    return true;
  };

const trimWhitespace: CmCommand = (view) => {
  if (view.state.readOnly) return false;
  const { doc } = view.state;
  const changes = [];
  for (let n = 1; n <= doc.lines; n += 1) {
    const line = doc.line(n);
    const trimmed = line.text.replace(/\s+$/, '');
    if (trimmed.length < line.text.length) changes.push({ from: line.from + trimmed.length, to: line.to });
  }
  if (changes.length > 0) view.dispatch({ changes, userEvent: 'delete' });
  return true;
};

/** Each selection written again after itself; without a selection, the line below. */
const duplicateSelection: CmCommand = (view) => {
  if (view.state.readOnly) return false;
  if (view.state.selection.ranges.every((r) => r.empty)) return copyLineDown(view);
  const changes = view.state.changeByRange((range) => {
    const text = view.state.sliceDoc(range.from, range.to);
    return {
      changes: { from: range.to, insert: text },
      range: EditorSelection.range(range.to, range.to + text.length),
    };
  });
  view.dispatch(changes, { userEvent: 'input' });
  return true;
};

/** The find panel, its replace field focused. */
const openReplace: CmCommand = (view) => {
  openSearchPanel(view);
  requestAnimationFrame(() => {
    const field = view.dom.querySelector<HTMLInputElement>('.cm-search input[name=replace]');
    field?.focus();
    field?.select();
  });
  return true;
};

/** The command each of the table's editor commands runs. */
const RUNS: Record<EditorCommandId, CmCommand> = {
  'editor.undo': undo,
  'editor.redo': redo,
  'editor.cursorUndo': undoSelection,
  'editor.cursorRedo': redoSelection,
  'editor.selectAll': selectAll,
  'editor.toggleComment': toggleComment,
  'editor.addComment': lineComment,
  'editor.removeComment': lineUncomment,
  'editor.toggleBlockComment': toggleBlockComment,
  'editor.copyLineUp': copyLineUp,
  'editor.copyLineDown': copyLineDown,
  'editor.moveLineUp': moveLineUp,
  'editor.moveLineDown': moveLineDown,
  'editor.deleteLine': deleteLine,
  'editor.insertLineAfter': insertBlankLine,
  'editor.insertLineBefore': insertLineBefore,
  'editor.addCursorAbove': addCursorAbove,
  'editor.addCursorBelow': addCursorBelow,
  'editor.addNextOccurrence': selectNextOccurrence,
  'editor.selectAllOccurrences': selectSelectionMatches,
  'editor.cursorsAtLineEnds': cursorsAtLineEnds,
  'editor.selectLine': selectLine,
  'editor.expandSelection': selectParentSyntax,
  'editor.jumpToBracket': cursorMatchingBracket,
  'editor.selectToBracket': selectMatchingBracket,
  'editor.indent': indentMore,
  'editor.outdent': indentLess,
  'editor.reindent': indentSelection,
  'editor.fold': foldCode,
  'editor.unfold': unfoldCode,
  'editor.toggleFold': toggleFold,
  'editor.foldAll': foldAll,
  'editor.unfoldAll': unfoldAll,
  'editor.find': openSearchPanel,
  'editor.replace': openReplace,
  'editor.findNext': findNext,
  'editor.findPrevious': findPrevious,
  'editor.goToLine': gotoLine,
  'editor.suggest': (view) => {
    closeCompletion(view);
    return startCompletion(view);
  },
  'editor.goToDefinition': jumpToDefinition,
  'editor.goToDeclaration': jumpToDeclaration,
  'editor.goToTypeDefinition': jumpToTypeDefinition,
  'editor.goToImplementation': jumpToImplementation,
  'editor.findReferences': findReferences,
  'editor.peekDefinition': peekDefinition,
  'editor.peekReferences': peekReferences,
  'editor.rename': renameSymbol,
  'editor.signatureHelp': showSignatureHelp,
  'editor.nextProblem': nextDiagnostic,
  'editor.previousProblem': previousDiagnostic,
  'editor.showProblems': openLintPanel,
  'editor.inlineEdit': (view) => views.get(view)?.inlineEdit(view) ?? false,
  'editor.cursorWordLeft': cursorGroupLeft,
  'editor.cursorWordRight': cursorGroupRight,
  'editor.cursorWordLeftSelect': selectGroupLeft,
  'editor.cursorWordRightSelect': selectGroupRight,
  'editor.deleteWordLeft': deleteGroupBackward,
  'editor.deleteWordRight': deleteGroupForward,
  'editor.deleteAllLeft': deleteLineBoundaryBackward,
  'editor.deleteAllRight': deleteLineBoundaryForward,
  'editor.cursorTop': cursorDocStart,
  'editor.cursorBottom': cursorDocEnd,
  'editor.cursorTopSelect': selectDocStart,
  'editor.cursorBottomSelect': selectDocEnd,
  'editor.transposeLetters': transposeChars,
  'editor.joinLines': joinLines,
  'editor.sortLinesAscending': sortLines(false),
  'editor.sortLinesDescending': sortLines(true),
  'editor.upperCase': changeCase(true),
  'editor.lowerCase': changeCase(false),
  'editor.trimWhitespace': trimWhitespace,
  'editor.duplicateSelection': duplicateSelection,
};

const isEditorCommand = (id: CommandId): id is EditorCommandId => id in RUNS;

function runIn(view: EditorView, id: CommandId): boolean {
  if (!isEditorCommand(id)) return false;
  return RUNS[id](view);
}

/** The language id VS Code would give a file, from its extension: enough for `editorLangId == typescript`. */
const LANGUAGES: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescriptreact',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascriptreact',
  rs: 'rust',
  py: 'python',
  go: 'go',
  json: 'json',
  jsonc: 'jsonc',
  md: 'markdown',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  vue: 'vue',
  svelte: 'svelte',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  sh: 'shellscript',
  swift: 'swift',
  java: 'java',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  rb: 'ruby',
  sql: 'sql',
  kt: 'kotlin',
  dart: 'dart',
  lua: 'lua',
  xml: 'xml',
  graphql: 'graphql',
};

/** The language id VS Code gives a file, from its path. */
export function languageIdOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return (dot > 0 && LANGUAGES[name.slice(dot + 1).toLowerCase()]) || 'plaintext';
}

/** The `when` context of an editor view: focus, selection, its file. */
export function editorContext(view: EditorView, target: Element | null): Record<string, string | boolean> {
  const path = views.get(view)?.path ?? '';
  const name = path.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const selection = view.state.selection;
  const language = LANGUAGES[ext.slice(1).toLowerCase()] ?? 'plaintext';
  return {
    editorFocus: true,
    editorTextFocus: Boolean(target && view.contentDOM.contains(target)),
    textInputFocus: true,
    inputFocus: true,
    editorHasSelection: selection.ranges.some((r) => !r.empty),
    editorHasMultipleSelections: selection.ranges.length > 1,
    editorReadonly: view.state.readOnly,
    editorLangId: language,
    resourceLangId: language,
    resourceExtname: ext,
    resourceFilename: name,
    resourcePath: path,
    resource: path,
    findWidgetVisible: Boolean(view.dom.querySelector('.cm-search')),
    suggestWidgetVisible: Boolean(view.dom.querySelector('.cm-tooltip-autocomplete')),
  };
}

setEditorTarget((target) => {
  const dom = target?.closest('.cm-editor');
  const view = dom instanceof HTMLElement ? EditorView.findFromDOM(dom) : null;
  if (!view) return null;
  return { context: editorContext(view, target), run: (id) => runIn(view, id) };
});

// From the palette: the editor last focused.
onAnyCommand((id) => {
  if (!isEditorCommand(id)) return;
  const view = focusedEditor();
  if (!view) return;
  view.focus();
  RUNS[id](view);
});

/** CodeMirror's key name (`Mod-Alt-ArrowUp`) as a chord (`mod+alt+up`), or null. */
export function chordOfCodeMirror(key: string): string | null {
  const parts = key.split(/-(?!$)/);
  const name = parts.pop();
  if (!name) return null;
  const NAMES: Record<string, string> = {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
    Backspace: 'backspace',
    Delete: 'delete',
    Home: 'home',
    End: 'end',
    PageUp: 'pageup',
    PageDown: 'pagedown',
    Enter: 'enter',
    Escape: 'escape',
    Tab: 'tab',
    Space: 'space',
    ' ': 'space',
  };
  const keyName = NAMES[name] ?? (/^F\d+$/.test(name) || name.length === 1 ? name.toLowerCase() : null);
  if (!keyName) return null;
  const mods = new Set<string>();
  for (const part of parts) {
    if (part === 'Mod' || part === 'Cmd' || part === 'Meta' || part === 'm') mods.add(isMac ? 'mod' : 'ctrl');
    else if (part === 'Ctrl' || part === 'Control' || part === 'c') mods.add('ctrl');
    else if (part === 'Alt' || part === 'a') mods.add('alt');
    else if (part === 'Shift' || part === 's') mods.add('shift');
    else return null;
  }
  // Mod is Ctrl off a Mac: the table writes it `mod`.
  if (!isMac && mods.has('ctrl') && parts.some((p) => p === 'Mod')) {
    mods.delete('ctrl');
    mods.add('mod');
  }
  return [...['mod', 'ctrl', 'alt', 'shift'].filter((m) => mods.has(m)), keyName].join('+');
}

const withShift = (chord: string) => {
  const parts = chord.split('+');
  const key = parts.pop() ?? '';
  return [...['mod', 'ctrl', 'alt', 'shift'].filter((m) => parts.includes(m) || m === 'shift'), key].join('+');
};

/** A CodeMirror binding that first lets a command take its key (one of the editor's, or the user's). */
function yielding(binding: KeyBinding): KeyBinding {
  const key = isMac ? (binding.mac ?? binding.key) : (binding.linux ?? binding.key);
  const chord = key ? chordOfCodeMirror(key) : null;
  if (!chord) return binding;
  const wrap = (command: CmCommand | undefined, at: string): CmCommand | undefined =>
    command &&
    ((view) => {
      const target = document.activeElement ?? view.contentDOM;
      return runChordIn(at, target) || command(view);
    });
  return { ...binding, run: wrap(binding.run, chord), shift: wrap(binding.shift, withShift(chord)) };
}

const commandOf = new Map<CmCommand, EditorCommandId>();
for (const command of COMMANDS) if (isEditorCommand(command.id)) commandOf.set(RUNS[command.id], command.id);

/**
 * CodeMirror's own keys, less those the table's commands take by default (AVA runs those, from keybindings.json),
 * each first offered to a command that takes the key: so every key in the editor can be changed.
 */
export function editorKeymap(): Extension {
  const bindings = [...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...lintKeymap].filter(
    (binding) => {
      const key = isMac ? (binding.mac ?? binding.key) : (binding.linux ?? binding.key);
      const chord = key ? chordOfCodeMirror(key) : null;
      const id = binding.run ? commandOf.get(binding.run) : undefined;
      return !(id && chord && defaultKeysOf(id).includes(chord));
    },
  );
  return keymap.of([...bindings, indentWithTab].map(yielding));
}

/** The editor's commands with the CodeMirror command each runs: for tests. */
export const EDITOR_RUNS = RUNS;
export const EDITOR_COMMAND_IDS = COMMANDS.filter((c) => c.scope === 'editor').map((c) => c.id);
