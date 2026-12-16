import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderOf } from '@codemirror/view';
import { useEffect, useRef } from 'react';

import { highlight } from '../CodeEditor';

/**
 * A query as it is written, on as many lines as it has: SQL coloured as PostgreSQL, PromQL as plain text. The block
 * changes when the editor is left (one undo step a change), not at each key.
 */
export function QueryEditor({
  value,
  sql,
  label,
  placeholder,
  onCommit,
}: {
  value: string;
  sql: boolean;
  label: string;
  placeholder?: string;
  onCommit: (value: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  const language = useRef(new Compartment());
  // The query as the block holds it: leaving the editor unchanged changes nothing.
  const latest = useRef(value);

  useEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          syntaxHighlighting(highlight),
          language.current.of([]),
          placeholderOf(placeholder ?? ''),
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
          EditorView.domEventHandlers({
            blur: (_e, v) => {
              const text = v.state.doc.toString();
              if (text !== latest.current) commit.current(text);
            },
          }),
          EditorView.theme({
            '&': { fontSize: '12px', maxHeight: '220px' },
            '&.cm-focused': { outline: 'none' },
            '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '18px', overflow: 'auto' },
            '.cm-content': { padding: '6px 0', caretColor: 'var(--color-foreground)' },
            '.cm-line': { padding: '0 8px' },
            '.cm-placeholder': { color: 'var(--color-faint)' },
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- made once; the value is put in below
  }, []);

  // The language: PostgreSQL's SQL, loaded on demand.
  useEffect(() => {
    if (!sql) {
      view.current?.dispatch({ effects: language.current.reconfigure([]) });
      return;
    }
    let gone = false;
    void LanguageDescription.matchLanguageName(languages, 'PostgreSQL')
      ?.load()
      .then((support) => {
        if (!gone) view.current?.dispatch({ effects: language.current.reconfigure(support) });
      });
    return () => {
      gone = true;
    };
  }, [sql]);

  // The block's query changed elsewhere (undo, an agent): the editor shows it unless it is being edited.
  useEffect(() => {
    latest.current = value;
    const editor = view.current;
    if (!editor || editor.hasFocus || editor.state.doc.toString() === value) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
  }, [value]);

  return (
    <div
      ref={host}
      className="min-w-0 flex-1 rounded-control border border-border bg-panel focus-within:border-accent"
    />
  );
}
