import { type Completion, pickedCompletion, snippet } from '@codemirror/autocomplete';
import { indentUnit } from '@codemirror/language';
import { Text, Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import { type Variables, expandSnippet, templateOf, unmarked } from './snippetSyntax';

/**
 * Writes a snippet (VS Code's syntax) in place of `from` to `to`, with CodeMirror's tab stops: Tab and ⇧Tab go through
 * them. The template is marked where CodeMirror's syntax falls short, and the marks come off as the change is made.
 */
export function applySnippet(
  view: EditorView,
  completion: Completion | null,
  from: number,
  to: number,
  body: string,
  variables: Variables,
) {
  const { state } = view;
  const base = /^\s*/.exec(state.doc.lineAt(from).text.slice(0, from - state.doc.lineAt(from).from))?.[0] ?? '';
  const template = templateOf(expandSnippet(body, variables, base, state.facet(indentUnit)));
  const write = snippet(template);
  write(
    {
      state,
      dispatch: (tr) => {
        const changes: { from: number; to: number; insert: Text }[] = [];
        tr.changes.iterChanges((start, end, _from, _to, inserted) =>
          changes.push({ from: start, to: end, insert: Text.of(unmarked(inserted.toString()).split('\n')) }),
        );
        view.dispatch({
          changes,
          selection: tr.selection,
          effects: tr.effects,
          annotations: [
            Transaction.userEvent.of('input.complete'),
            ...(completion ? [pickedCompletion.of(completion)] : []),
          ],
          scrollIntoView: true,
        });
      },
    },
    completion,
    from,
    to,
  );
}

/** What a snippet writes, for the list: its defaults, its variables by name (`$TM_FILENAME`). */
export function snippetPreview(body: string): string {
  return expandSnippet(body, (name) => `$${name}`, '', '  ').text;
}

/** A completion's text to come, beside the list. */
export function previewNode(text: string): HTMLElement {
  const pre = document.createElement('pre');
  pre.className = 'cm-snippet-preview';
  const lines = text.split('\n');
  pre.textContent = lines.length > 14 ? [...lines.slice(0, 14), '…'].join('\n') : text;
  return pre;
}
