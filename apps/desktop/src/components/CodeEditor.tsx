import { history } from '@codemirror/commands';
import { jsonParseLinter } from '@codemirror/lang-json';
import {
  bracketMatching,
  foldGutter,
  HighlightStyle,
  indentOnInput,
  LanguageDescription,
  syntaxHighlighting,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { type Diagnostic as CmDiagnostic, linter, lintGutter, openLintPanel, setDiagnostics } from '@codemirror/lint';
import { getChunks, getOriginalDoc, unifiedMergeView } from '@codemirror/merge';
import { highlightSelectionMatches, search } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, type Extension, Text, Transaction } from '@codemirror/state';
import {
  crosshairCursor,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  rectangularSelection,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { useEffect, useRef } from 'react';

import type { LineChange } from '@/lib/api';
import { codeActions, hasCodeActions, openCodeActionsAt } from '@/lib/codeActions';
import { mergeConflicts } from '@/lib/conflictView';
import { debugEditor } from '@/lib/debugEditor';
import { type Diagnostic, onOpenProblems } from '@/lib/diagnostics';
import { editorKeymap, registerEditor } from '@/lib/editorCommands';
import { tabTakesCompletion, writingCompletions } from '@/lib/editorCompletions';
import {
  DEFAULT_OPTIONS,
  type EditorConfig,
  type EditorOptions,
  indentationOf,
  optionExtensions,
} from '@/lib/editorOptions';
import { type GhostSource, ghostText } from '@/lib/ghostText';
import { type BlameLine, blameCard, gitGutter, inlineBlame } from '@/lib/gitGutter';
import { chunkLines } from '@/lib/hunks';
import { installState, type LspSession, languageServer, lspDiagnostics, onInstalls, onLspDiagnostics } from '@/lib/lsp';
import { minimap } from '@/lib/minimap';
import { peek } from '@/lib/peek';
import { stickyScroll } from '@/lib/stickyScroll';
import { forgetView, noteFocus, reportActivity } from '@/lib/symbols';
import { testGutter } from '@/lib/testGutter';

import { editorMenu } from './editorMenu';
import { useOverlay } from './Overlay';

/**
 * Colours from the theme's syntax tokens, so every AVA theme colours code its own way. The finer ones (tags,
 * attributes, constants…) come from an imported VS Code theme, and fall back on the broad ones.
 */
const syntax = (name: string, fallback: string) => `var(--ava-syntax-${name}, var(--ava-syntax-${fallback}))`;

export const highlight = HighlightStyle.define([
  {
    tag: [t.keyword, t.controlKeyword, t.moduleKeyword],
    color: 'var(--ava-syntax-keyword)',
    fontStyle: 'var(--ava-syntax-keyword-style, normal)',
  },
  { tag: t.operatorKeyword, color: syntax('operator', 'keyword') },
  { tag: [t.string, t.special(t.string), t.character], color: 'var(--ava-syntax-string)' },
  { tag: t.regexp, color: syntax('regexp', 'string') },
  { tag: t.number, color: 'var(--ava-syntax-number)' },
  { tag: [t.bool, t.null, t.atom], color: syntax('constant', 'number') },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: 'var(--ava-syntax-comment)',
    fontStyle: 'var(--ava-syntax-comment-style, italic)',
  },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName],
    color: 'var(--ava-syntax-function)',
    fontStyle: 'var(--ava-syntax-function-style, normal)',
  },
  { tag: [t.typeName, t.namespace], color: 'var(--ava-syntax-type)' },
  { tag: t.className, color: syntax('class', 'type') },
  { tag: t.tagName, color: syntax('tag', 'type') },
  { tag: [t.propertyName, t.definition(t.propertyName)], color: 'var(--ava-syntax-property)' },
  {
    tag: t.attributeName,
    color: syntax('attribute', 'property'),
    fontStyle: 'var(--ava-syntax-attribute-style, normal)',
  },
  { tag: [t.punctuation, t.separator, t.bracket], color: 'var(--ava-syntax-punctuation)' },
  { tag: t.operator, color: syntax('operator', 'punctuation') },
  { tag: [t.variableName, t.definition(t.variableName)], color: 'var(--ava-syntax-variable)' },
  { tag: [t.heading], color: syntax('heading', 'keyword'), fontWeight: '600' },
  { tag: [t.link, t.url], color: syntax('link', 'string'), textDecoration: 'underline' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.strong], fontWeight: '600' },
  { tag: [t.meta, t.annotation], color: 'var(--ava-syntax-comment)' },
  { tag: t.invalid, color: 'var(--ava-danger)' },
]);

export const chrome = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--ava-panel)', color: 'var(--ava-fg)' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--ava-code-size, 12.5px)',
    fontVariantLigatures: 'var(--ava-code-ligatures, normal)',
    lineHeight: '1.6',
  },
  // An imported VS Code theme's editor colours (cursor, selection, line, gutter) where it has them.
  '.cm-content': { caretColor: 'var(--ava-editor-cursor, var(--ava-accent))', paddingBlock: '8px' },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--ava-editor-cursor, var(--ava-accent))',
    borderLeftWidth: '2px',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--ava-panel)',
    color: 'var(--ava-editor-gutter, var(--ava-faint))',
    border: 'none',
    paddingLeft: '8px',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--ava-editor-gutter-active, var(--ava-muted))',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--ava-editor-line, color-mix(in srgb, var(--ava-hover) 60%, transparent))',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--ava-editor-selection, color-mix(in srgb, var(--ava-accent) 28%, transparent)) !important',
  },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--ava-accent) 14%, transparent)' },
  '.cm-matchingBracket': { backgroundColor: 'var(--ava-active)', outline: '1px solid var(--ava-border-strong)' },
  '.cm-foldGutter span': { color: 'var(--ava-faint)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--ava-warning) 30%, transparent)' },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in srgb, var(--ava-warning) 55%, transparent)',
  },
  // The find widget, VS Code-like: at the top, compact.
  '.cm-panels': { backgroundColor: 'var(--ava-window)', color: 'var(--ava-fg)', fontFamily: 'var(--font-sans)' },
  '.cm-panels-top': { borderBottom: '1px solid var(--ava-border)' },
  '.cm-panel.cm-search': { padding: '6px 10px', fontSize: '12px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': { fontSize: '12px' },
  '.cm-textfield': {
    backgroundColor: 'var(--ava-panel)',
    border: '1px solid var(--ava-border-strong)',
    borderRadius: '6px',
    padding: '3px 6px',
    color: 'var(--ava-fg)',
  },
  '.cm-textfield:focus': { outline: 'none', borderColor: 'var(--ava-accent)' },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--ava-active)',
    border: '1px solid var(--ava-border-strong)',
    borderRadius: '6px',
    color: 'var(--ava-fg)',
    padding: '2px 8px',
  },
  '.cm-panel.cm-search label': { color: 'var(--ava-muted)' },
  '.cm-panel button[name=close]': { color: 'var(--ava-muted)', fontSize: '16px' },
  // Problems: wavy lines under the code, a mark in the gutter, the message on hover.
  '.cm-lintRange-error': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--ava-danger)',
    textDecorationSkipInk: 'none',
    textUnderlineOffset: '3px',
  },
  '.cm-lintRange-warning': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--ava-warning)',
    textDecorationSkipInk: 'none',
    textUnderlineOffset: '3px',
  },
  '.cm-lintRange-info': {
    backgroundImage: 'none',
    textDecoration: 'underline dotted var(--ava-accent)',
    textUnderlineOffset: '3px',
  },
  '.cm-gutter-lint': { width: '14px' },
  '.cm-lint-marker': { width: '8px', height: '8px', borderRadius: '50%', content: 'none' },
  '.cm-lint-marker-error': { backgroundColor: 'var(--ava-danger)' },
  '.cm-lint-marker-warning': { backgroundColor: 'var(--ava-warning)' },
  '.cm-lint-marker-info': { backgroundColor: 'var(--ava-accent)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--ava-panel)',
    border: '1px solid var(--ava-border-strong)',
    borderRadius: '8px',
    boxShadow: '0 8px 24px rgb(0 0 0 / 0.25)',
    overflow: 'hidden',
  },
  '.cm-tooltip-lint': { padding: '2px', maxWidth: '520px' },
  '.cm-diagnostic': {
    fontFamily: 'var(--font-sans)',
    fontSize: '12px',
    padding: '6px 10px',
    whiteSpace: 'pre-wrap',
    borderLeft: '3px solid transparent',
  },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--ava-danger)' },
  '.cm-diagnostic-warning': { borderLeftColor: 'var(--ava-warning)' },
  '.cm-diagnostic-info': { borderLeftColor: 'var(--ava-accent)' },
  '.cm-diagnosticSource': { color: 'var(--ava-faint)', fontSize: '11px', marginTop: '2px' },
  '.cm-panel.cm-panel-lint': { fontFamily: 'var(--font-sans)', fontSize: '12px' },
  '.cm-panel.cm-panel-lint ul': { maxHeight: '180px' },
  '.cm-panel.cm-panel-lint [aria-selected]': { backgroundColor: 'var(--ava-active)', color: 'var(--ava-fg)' },
  '.cm-panel.cm-panel-lint ul:focus [aria-selected]': { backgroundColor: 'var(--ava-active)' },
  // Diffs (an agent's proposal, git's changes): mint for what comes, coral for what goes, from the theme.
  '&.cm-merge-b .cm-changedLine, .cm-inlineChangedLine': {
    backgroundColor: 'color-mix(in oklab, var(--ava-success) 10%, transparent)',
  },
  '&.cm-merge-b .cm-changedText': { background: 'none' },
  '.cm-deletedChunk': { backgroundColor: 'color-mix(in oklab, var(--ava-danger) 9%, transparent)' },
  '&.cm-merge-b .cm-deletedText': { background: 'color-mix(in oklab, var(--ava-danger) 22%, transparent)' },
  '&.cm-merge-b .cm-changedLineGutter': { background: 'var(--ava-success)' },
  '.cm-deletedLineGutter': { background: 'var(--ava-danger)' },
  '.cm-deletedChunk .cm-chunkButtons button': {
    fontFamily: 'var(--font-sans)',
    fontSize: '11.5px',
    fontWeight: '500',
    borderRadius: '6px',
    padding: '1px 8px',
    margin: '0 0 0 4px',
  },
  '.cm-deletedChunk .cm-chunkButtons button[name=accept]': {
    background: 'var(--ava-accent)',
    color: 'var(--ava-on-accent)',
  },
  '.cm-deletedChunk .cm-chunkButtons button[name=reject]': {
    background: 'var(--ava-panel)',
    color: 'var(--ava-muted)',
    boxShadow: 'inset 0 0 0 1px var(--ava-border-strong)',
  },
});

/** How code looks, for the editors inside this one (a peek). */
const look = [syntaxHighlighting(highlight), chrome];

/** The language of a file, from its name: loaded on demand. */
export async function languageOf(path: string) {
  const name = path.split('/').pop() ?? path;
  const description = LanguageDescription.matchFilename(languages, name);
  return description ? description.load() : null;
}

export type EditorHandle = { view: EditorView };

/**
 * One file in CodeMirror: VS Code's usual keys (find with ⌘F, replace with ⌥⌘F, go to line with ⌃G, ⌘D, multiple
 * cursors…), syntax colours from the theme. `onChange` reports each edit; ⌘S is the app's.
 */
export function CodeEditor({
  path,
  text,
  reveal,
  diagnostics,
  readOnly = false,
  plain = false,
  onChange,
  onTyping,
  onCursor,
  onReady,
  onInlineEdit,
  onSelect,
  complete,
  original,
  controls = 'review',
  onChunk,
  lsp,
  onLsp,
  options,
  editorConfig = null,
  git,
  extensions = [],
}: {
  /** More of CodeMirror, given when the view is made (an agent's proposal to review, say). */
  extensions?: Extension[];
  path: string;
  text: string;
  /** A diff: the text before, shown inline against `text` (chunks can be reverted one by one). */
  original?: string;
  /**
   * The buttons on each change of a diff: accept or reject (a proposal), revert only (git), stage and revert (git's
   * working tree), unstage (git's staged changes), or none.
   */
  controls?: 'review' | 'revert' | 'stage' | 'unstage' | 'none';
  /** A change's Stage or Unstage button, with the change as lines from the original text to this one. */
  onChunk?: (view: EditorView, change: LineChange) => void;
  /** The project whose language server this file talks to: hover, definition, completion, live problems. */
  lsp?: string;
  /** What the language server for this file is: running, missing (and how to install it), or none. */
  onLsp?: (session: LspSession) => void;
  /** settings.json's editor settings; the defaults without. */
  options?: EditorOptions;
  /** What `.editorconfig` says for this file: its indentation wins. */
  editorConfig?: EditorConfig | null;
  /**
   * Git in the editor: the staged text the gutter compares with, who changed a line, the file's changes, and staging
   * one change of the editor's text (the peek's Stage).
   */
  git?: {
    base: string | null;
    blame: ((line: number) => Promise<BlameLine | null>) | null;
    onChanges: () => void;
    stage: ((change: LineChange, text: string) => Promise<void>) | null;
  };
  /** Moves the cursor there, from 1, when it changes. */
  reveal: { line: number; column: number; length?: number; at: number } | null;
  /** The linters' problems, for the file as saved. */
  diagnostics?: Diagnostic[];
  readOnly?: boolean;
  /** A large file (`lib/largeFile.ts`): the text and the keys, nothing that reads the whole of it. */
  plain?: boolean;
  onChange: (text: string) => void;
  /** In a `plain` editor, in place of `onChange`: the text changed, and is made when it is read. */
  onTyping?: (read: () => string) => void;
  onCursor: (line: number, column: number) => void;
  onReady?: (view: EditorView | null) => void;
  /** Ctrl+K: an instruction for the agent, on the selection or at the cursor. */
  onInlineEdit?: (view: EditorView) => void;
  /** The selection or the cursor moved. */
  onSelect?: (view: EditorView) => void;
  /** Ghost text: where suggestions come from, none for no ghost text. */
  complete?: GhostSource;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { openMenu } = useOverlay();
  const view = useRef<EditorView | null>(null);
  const language = useRef(new Compartment());
  const server = useRef(new Compartment());
  const settings = useRef(new Compartment());
  const gitPart = useRef(new Compartment());
  const gitRef = useRef(git);
  gitRef.current = git;
  const gitExtensions = () => {
    const g = gitRef.current;
    if (!g || readOnly) return [];
    return [
      blameCard,
      g.base === null
        ? []
        : gitGutter(g.base, () => ({
            stage: gitRef.current?.stage ?? null,
            onChanges: () => gitRef.current?.onChanges(),
          })),
      g.blame ? inlineBlame((line) => gitRef.current?.blame?.(line) ?? Promise.resolve(null)) : [],
    ];
  };
  const shown = options ?? DEFAULT_OPTIONS;
  // A file's own editor, not a diff, a preview or a side of the merge editor.
  const isFile = lsp !== undefined && !readOnly && original === undefined;
  const configure = (doc: Text) => [
    optionExtensions(shown, indentationOf(shown, editorConfig, doc), readOnly),
    isFile && shown.stickyScroll ? stickyScroll() : [],
    isFile && shown.minimap ? minimap(doc) : [],
  ];
  // The problems shown: the linters' (after a save) and the language server's (while typing).
  const lintList = useRef<CmDiagnostic[]>([]);
  const serverUri = useRef<string | null>(null);
  const showDiagnostics = (target: EditorView) => {
    const live = serverUri.current ? lspDiagnostics(target, serverUri.current) : [];
    const all: CmDiagnostic[] = [...lintList.current, ...live];
    // A problem's hover offers the fixes for it, as VS Code's "Quick Fix…".
    const fixable = hasCodeActions(target);
    target.dispatch(
      setDiagnostics(
        target.state,
        fixable ? all.map((d) => ({ ...d, actions: [{ name: 'Quick fix…', apply: openCodeActionsAt }] })) : all,
      ),
    );
  };
  const callbacks = useRef({ onChange, onTyping, onCursor, onInlineEdit, onSelect, complete, onChunk });
  callbacks.current = { onChange, onTyping, onCursor, onInlineEdit, onSelect, complete, onChunk };
  const emmetOn = useRef(shown.emmet);
  emmetOn.current = shown.emmet;
  // The text this view last took or gave, so its own edits coming back as `text` are not compared with the document.
  const known = useRef(text);
  const taking = useRef(false);

  // One view per file: its own undo history, like an editor tab.
  useEffect(() => {
    if (!host.current) return;
    const doc = Text.of(text.split(/\r\n?|\n/));
    known.current = text;
    const state = EditorState.create({
      doc,
      extensions: [
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        ...(plain ? [] : [foldGutter(), indentOnInput(), syntaxHighlighting(highlight)]),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        bracketMatching(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        ...(plain ? [] : [lintGutter()]),
        ...(/\.json$/i.test(path) && !plain ? [linter(jsonParseLinter(), { delay: 300 })] : []),
        ...(readOnly || plain
          ? []
          : [
              writingCompletions(path, () => emmetOn.current),
              ghostText(() => callbacks.current.complete),
              tabTakesCompletion,
            ]),
        ...(readOnly || plain || original !== undefined ? [] : [codeActions(), mergeConflicts()]),
        ...(lsp && !readOnly && original === undefined ? [debugEditor(lsp, path), testGutter(lsp, path)] : []),
        ...(isFile ? [peek({ projectId: lsp, path, look, language: languageOf }), reportActivity] : []),
        // Keys: CodeMirror's own for typing and moving; every command's key is AVA's (lib/commands.ts).
        editorKeymap(),
        language.current.of([]),
        server.current.of([]),
        gitPart.current.of(gitExtensions()),
        settings.current.of(configure(doc)),
        ...(original === undefined
          ? []
          : [
              unifiedMergeView({
                original,
                mergeControls: {
                  review: true,
                  revert: revertControl,
                  stage: gitControl('Stage', true, (view, change) => callbacks.current.onChunk?.(view, change)),
                  unstage: gitControl('Unstage', false, (view, change) => callbacks.current.onChunk?.(view, change)),
                  none: false,
                }[controls],
                gutter: true,
                highlightChanges: true,
              }),
            ]),
        ...extensions,
        chrome,
        EditorState.readOnly.of(readOnly),
        EditorView.updateListener.of((update) => {
          if (update.focusChanged && update.view.hasFocus) noteFocus(update.view);
          if (update.docChanged && !taking.current) {
            const { doc } = update.state;
            const read = () => (known.current = doc.toString());
            if (plain) callbacks.current.onTyping?.(read);
            else callbacks.current.onChange(read());
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            callbacks.current.onCursor(line.number, head - line.from + 1);
            callbacks.current.onSelect?.(update.view);
          }
        }),
      ],
    });
    const created = new EditorView({ state, parent: host.current });
    registerEditor(created, {
      path,
      inlineEdit: (target) => {
        if (!callbacks.current.onInlineEdit || readOnly) return false;
        callbacks.current.onInlineEdit(target);
        return true;
      },
    });
    view.current = created;
    onReady?.(created);
    let cancelled = false;
    if (!plain) {
      void languageOf(path).then((support) => {
        if (!cancelled && support) created.dispatch({ effects: language.current.reconfigure(support) });
      });
    }
    let unsubscribe = () => {};
    let stopWatching = () => {};
    if (lsp && !readOnly && original === undefined) {
      const attach = () =>
        void languageServer(lsp, path).then(({ session, extension, uri }) => {
          if (cancelled) return;
          onLsp?.(session);
          // A missing server: once AVA has installed it, the file joins it without reopening.
          stopWatching();
          if (session.kind === 'missing') {
            const language = session.language;
            stopWatching = onInstalls(() => {
              if (installState(language)?.state === 'done') {
                stopWatching();
                attach();
              }
            });
          }
          if (!extension || !uri) return;
          serverUri.current = uri;
          created.dispatch({ effects: server.current.reconfigure(extension) });
          unsubscribe = onLspDiagnostics(uri, () => showDiagnostics(created));
          showDiagnostics(created);
        });
      attach();
    } else {
      onLsp?.({ kind: 'none' });
    }
    return () => {
      cancelled = true;
      unsubscribe();
      stopWatching();
      serverUri.current = null;
      onReady?.(null);
      forgetView(created);
      created.destroy();
      view.current = null;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- a new view only for another file
  }, [path, readOnly, plain]);

  // The staged text moved (a commit, staging), or blame was turned on or off.
  const gitKey = `${git?.base ?? '\u0000none'}\u0000${Boolean(git?.blame)}`;
  useEffect(() => {
    view.current?.dispatch({ effects: gitPart.current.reconfigure(gitExtensions()) });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the git props
  }, [gitKey]);

  // A setting changed, or .editorconfig was read: the view keeps its text and history.
  const optionsKey = JSON.stringify([shown, editorConfig]);
  useEffect(() => {
    const current = view.current;
    if (!current) return;
    current.dispatch({ effects: settings.current.reconfigure(configure(current.state.doc)) });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the options
  }, [optionsKey]);

  // The text changed elsewhere (the same file in another group, the disk): only the part that differs is replaced, so
  // the cursor stays where it was and ⌘Z here never undoes what was typed elsewhere.
  useEffect(() => {
    const current = view.current;
    if (!current || text === known.current) return;
    const change = difference(current.state.doc.toString(), text);
    known.current = text;
    if (!change) return;
    taking.current = true;
    current.dispatch({ changes: change, annotations: Transaction.addToHistory.of(false) });
    taking.current = false;
  }, [text]);

  // The linters' problems, mapped from lines and columns to the text; edits since then move them along.
  useEffect(() => {
    const current = view.current;
    if (!current || !diagnostics || /\.json$/i.test(path)) return;
    const doc = current.state.doc;
    const at = (line: number, column: number) => {
      const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
      return Math.min(l.from + Math.max(0, column - 1), l.to);
    };
    lintList.current = diagnostics.map((d) => {
      const from = at(d.line, d.column);
      return {
        from,
        to: Math.max(from, at(d.endLine, d.endColumn)),
        severity: d.severity,
        message: d.message,
        source: d.source,
      };
    });
    showDiagnostics(current);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- showDiagnostics reads refs only
  }, [diagnostics, path]);

  useEffect(
    () =>
      onOpenProblems(() => {
        if (view.current) openLintPanel(view.current);
      }),
    [],
  );

  useEffect(() => {
    const current = view.current;
    if (!current || !reveal) return;
    const doc = current.state.doc;
    const line = doc.line(Math.max(1, Math.min(reveal.line, doc.lines)));
    const from = Math.min(line.from + reveal.column - 1, line.to);
    const to = Math.min(from + (reveal.length ?? 0), line.to);
    current.dispatch({
      selection: EditorSelection.single(from, to),
      effects: EditorView.scrollIntoView(from, { y: 'center' }),
    });
    current.focus();
  }, [reveal]);

  return (
    <div
      ref={host}
      onContextMenu={(event) => {
        if (view.current) openMenu(event, editorMenu(view.current));
      }}
      className="min-h-0 flex-1 overflow-hidden"
    />
  );
}

/** A git diff's button on a change: Revert puts the staged text back; there is nothing to accept. */
function revertControl(type: 'accept' | 'reject', action: (e: MouseEvent) => void): HTMLElement {
  const button = document.createElement('button');
  if (type === 'accept') {
    button.hidden = true;
    return button;
  }
  button.name = 'reject';
  button.textContent = 'Revert';
  button.title = 'Revert this change';
  button.onmousedown = action;
  return button;
}

/**
 * A git diff's buttons on a change, for staging: Stage (or Unstage) sends the change as lines; Revert, when `revert`,
 * puts the original text back in the editor.
 */
function gitControl(label: string, revert: boolean, run: (view: EditorView, change: LineChange) => void) {
  return (type: 'accept' | 'reject', action: (e: MouseEvent) => void): HTMLElement => {
    const button = document.createElement('button');
    if (type === 'reject') {
      if (!revert) {
        button.hidden = true;
        return button;
      }
      button.name = 'reject';
      button.textContent = 'Revert';
      button.title = 'Revert this change in the file';
      button.onmousedown = action;
      return button;
    }
    button.name = 'accept';
    button.textContent = label;
    button.title = `${label} this change`;
    button.onmousedown = (event) => {
      event.preventDefault();
      const view = EditorView.findFromDOM(button);
      if (!view) return;
      const pos = view.posAtDOM(button);
      const chunk = getChunks(view.state)?.chunks.find((c) => pos >= c.fromB && pos <= Math.max(c.fromB, c.toB));
      if (chunk) run(view, chunkLines(chunk, getOriginalDoc(view.state), view.state.doc));
    };
    return button;
  };
}

/** The one span that turns `before` into `after`: what lies between their common start and their common end. */
export function difference(before: string, after: string): { from: number; to: number; insert: string } | null {
  if (before === after) return null;
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let end = 0;
  while (
    end < shortest - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  ) {
    end += 1;
  }
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}
