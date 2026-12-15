import { history } from '@codemirror/commands';
import { bracketMatching, foldGutter, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { MergeView, mergeViewSiblings } from '@codemirror/merge';
import { highlightSelectionMatches, search } from '@codemirror/search';
import { Compartment, EditorState, type Extension, Transaction } from '@codemirror/state';
import {
  crosshairCursor,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  rectangularSelection,
} from '@codemirror/view';
import { useEffect, useRef } from 'react';

import type { LineChange } from '@/lib/api';
import { editorKeymap, registerEditor } from '@/lib/editorCommands';
import { type EditorOptions, indentationOf, optionExtensions } from '@/lib/editorOptions';
import { icon, ICONS } from '@/lib/gitGutter';
import { chunkLines, textOf } from '@/lib/hunks';
import { forgetView, noteFocus } from '@/lib/symbols';

import { chrome, difference, highlight, languageOf } from './CodeEditor';
import { editorMenu } from './editorMenu';
import { useOverlay } from './Overlay';

/** The colours of the two sides, over the editor's own: coral for what goes on the left, mint for what comes. */
const sides = EditorView.theme({
  '&.cm-merge-a .cm-changedLine': { backgroundColor: 'color-mix(in oklab, var(--ava-danger) 9%, transparent)' },
  '&.cm-merge-a .cm-changedText': { background: 'color-mix(in oklab, var(--ava-danger) 22%, transparent)' },
  '&.cm-merge-a .cm-changedLineGutter': { background: 'var(--ava-danger)' },
  '&.cm-merge-b .cm-changedText': { background: 'color-mix(in oklab, var(--ava-success) 22%, transparent)' },
  // Where the other side has lines this one has not.
  '.cm-mergeSpacer': {
    backgroundImage: 'repeating-linear-gradient(-45deg, var(--ava-border) 0 1px, transparent 1px 7px)',
  },
  '.cm-collapsedLines': {
    padding: '4px 12px',
    fontFamily: 'var(--font-sans)',
    fontSize: '11.5px',
    color: 'var(--ava-muted)',
    background: 'var(--ava-hover)',
  },
  '.cm-collapsedLines:hover': { color: 'var(--ava-fg)', background: 'var(--ava-active)' },
  '.cm-collapsedLines:before': { content: '"↕"' },
  '.cm-collapsedLines:after': { content: '""' },
});

/** Unchanged stretches fold, three lines left around each change, as VS Code's. */
const FOLDED = { margin: 3, minSize: 4 };

const MINUS = ['M228,128a12,12,0,0,1-12,12H40a12,12,0,0,1,0-24H216A12,12,0,0,1,228,128Z'];

/**
 * A diff side by side, the old text on the left: both in the editor's own look, lines facing each other, the right one
 * editable unless `readOnly`. Each change's buttons stand between the two. `text` and `original` may change under it:
 * the view, its scroll and its undo history stay.
 */
export function SideBySideDiff({
  path,
  originalPath = path,
  original,
  text,
  readOnly,
  controls,
  folded,
  options,
  onChunk,
  onChange,
  onSelect,
  onReady,
}: {
  path: string;
  /** The left text's file, when it is another one (two files compared). */
  originalPath?: string;
  original: string;
  text: string;
  readOnly: boolean;
  /** Each change's buttons: Stage and Revert (the working tree), Unstage (staged changes), Revert, or none. */
  controls: 'stage' | 'unstage' | 'revert' | 'none';
  /** Unchanged stretches folded; each unfolds with a click. */
  folded: boolean;
  options: EditorOptions;
  onChunk?: (view: EditorView, change: LineChange) => void;
  onChange: (text: string) => void;
  onSelect?: (view: EditorView) => void;
  /** The right side's editor, the one commands act on. */
  onReady?: (view: EditorView | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const merge = useRef<MergeView | null>(null);
  const settings = useRef(new Compartment());
  const { openMenu } = useOverlay();
  const callbacks = useRef({ onChunk, onChange, onSelect });
  callbacks.current = { onChunk, onChange, onSelect };
  const configure = (doc: EditorState['doc'], fixed: boolean) =>
    optionExtensions(options, indentationOf(options, null, doc), fixed);

  useEffect(() => {
    const parent = host.current;
    if (!parent) return undefined;
    const language = new Compartment();
    const side = (doc: EditorState['doc'], fixed: boolean, more: Extension): Extension => [
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      foldGutter(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      syntaxHighlighting(highlight),
      bracketMatching(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      editorKeymap(),
      language.of([]),
      settings.current.of(configure(doc, fixed)),
      sides,
      chrome,
      EditorState.readOnly.of(fixed),
      EditorView.updateListener.of((update) => {
        if (update.focusChanged && update.view.hasFocus) noteFocus(update.view);
      }),
      more,
    ];
    const before = textOf(original);
    const after = textOf(text);
    const view = new MergeView({
      parent,
      a: { doc: before, extensions: side(before, true, []) },
      b: {
        doc: after,
        extensions: side(after, readOnly, [
          history(),
          indentOnInput(),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
            if (update.selectionSet || update.docChanged) callbacks.current.onSelect?.(update.view);
          }),
        ]),
      },
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: folded ? FOLDED : undefined,
      ...(controls === 'none'
        ? {}
        : {
            revertControls: 'a-to-b' as const,
            renderRevertControl: () =>
              changeButtons(controls, (index) => {
                const chunk = view.chunks[index];
                if (chunk) callbacks.current.onChunk?.(view.b, chunkLines(chunk, view.a.state.doc, view.b.state.doc));
              }),
          }),
    });
    merge.current = view;
    registerEditor(view.a, { path: originalPath, inlineEdit: () => false });
    registerEditor(view.b, { path, inlineEdit: () => false });
    onReady?.(view.b);
    // Long lines scroll sideways together. The shorter side stops at its end: that is no reason to pull the other back.
    const settled = new Map<HTMLElement, number>();
    for (const [from, to] of [
      [view.a.scrollDOM, view.b.scrollDOM],
      [view.b.scrollDOM, view.a.scrollDOM],
    ] as const) {
      from.addEventListener('scroll', () => {
        if (settled.get(from) === from.scrollLeft) return;
        settled.delete(from);
        to.scrollLeft = from.scrollLeft;
        settled.set(to, to.scrollLeft);
      });
    }
    let live = true;
    for (const [editor, file] of [
      [view.a, originalPath],
      [view.b, path],
    ] as const) {
      void languageOf(file).then((support) => {
        if (live && support) editor.dispatch({ effects: language.reconfigure(support) });
      });
    }
    return () => {
      live = false;
      onReady?.(null);
      forgetView(view.a);
      forgetView(view.b);
      view.destroy();
      merge.current = null;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- a new view only for other files or buttons
  }, [path, originalPath, readOnly, controls]);

  // Staged, saved elsewhere, another commit: only what differs is replaced, so the cursor and the scroll stay.
  useEffect(() => {
    const view = merge.current;
    if (!view) return;
    for (const [editor, next] of [
      [view.a, original],
      [view.b, text],
    ] as const) {
      const changes = difference(editor.state.doc.toString(), next.replace(/\r\n/g, '\n'));
      if (changes) editor.dispatch({ changes, annotations: Transaction.addToHistory.of(false) });
    }
  }, [original, text]);

  const first = useRef(true);
  useEffect(() => {
    if (!first.current) merge.current?.reconfigure({ collapseUnchanged: folded ? FOLDED : undefined });
    first.current = false;
  }, [folded]);

  const optionsKey = JSON.stringify(options);
  useEffect(() => {
    const view = merge.current;
    if (!view) return;
    for (const [editor, fixed] of [
      [view.a, true],
      [view.b, readOnly],
    ] as const) {
      editor.dispatch({ effects: settings.current.reconfigure(configure(editor.state.doc, fixed)) });
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the options
  }, [optionsKey]);

  return (
    <div
      ref={host}
      onContextMenu={(event) => {
        const found = event.target instanceof HTMLElement ? EditorView.findFromDOM(event.target) : null;
        if (found && mergeViewSiblings(found)) openMenu(event, editorMenu(found));
      }}
      className="min-h-0 flex-1 overflow-hidden [&_.cm-merge-revert]:w-auto! [&_.cm-merge-revert]:min-w-12! [&_.cm-merge-revert]:border-x [&_.cm-merge-revert]:border-border [&_.cm-mergeView]:h-full [&_.cm-mergeViewEditor+.cm-mergeViewEditor]:border-l [&_.cm-mergeViewEditor+.cm-mergeViewEditor]:border-border [&_.cm-mergeViewEditors]:min-h-full"
    />
  );
}

/**
 * A change's buttons, between the two sides: its Stage or Unstage, and Revert, which puts the left text back on the
 * right. MergeView places them, numbers them (`data-chunk`) and reverts on the press of whatever is inside.
 */
function changeButtons(controls: 'stage' | 'unstage' | 'revert', run: (chunk: number) => void): HTMLElement {
  const box = document.createElement('div');
  // The text starts 8 px down (the editor's own padding).
  box.className = 'absolute inset-x-0 mt-2 flex justify-center gap-0.5';
  const button = (label: string, paths: string[]) => {
    const made = document.createElement('button');
    made.type = 'button';
    made.title = label;
    made.setAttribute('aria-label', label);
    made.className =
      'static! grid! size-5! place-items-center rounded-[6px] text-muted hover:bg-active! hover:text-foreground [&_svg]:size-3';
    made.append(icon(paths));
    box.append(made);
    return made;
  };
  if (controls !== 'revert') {
    const stage = button(
      controls === 'stage' ? 'Stage this change' : 'Unstage this change',
      controls === 'stage' ? ICONS.plus : MINUS,
    );
    stage.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    stage.addEventListener('click', () => run(Number(box.dataset.chunk)));
  }
  if (controls !== 'unstage') {
    const revert = button('Revert this change in the file', ICONS.undo);
    // From the keyboard, a click without a press.
    revert.addEventListener('click', (event) => {
      if (event.detail === 0) revert.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
  }
  return box;
}
