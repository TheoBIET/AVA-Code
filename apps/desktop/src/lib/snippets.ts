import type { Completion, CompletionSource } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { useEffect } from 'react';

import { type Snippet, api, errorMessage } from './api';
import { regionAt } from './codeContext';
import { watchFolder } from './folderWatch';
import { notify } from './notify';
import { applySnippet, previewNode, snippetPreview } from './snippetApply';
import { matchingSnippets, variablesAt } from './snippetMatch';

/**
 * The user's snippets (VS Code's format, `snippets.rs`) as completions: their prefix, for the languages they name, next
 * to the language server's. Read for the project on screen, and again when the window comes back or one of its files
 * changes.
 */
type Shown = { root: string; name: string; snippets: Snippet[] };

let shown: Shown = { root: '', name: '', snippets: [] };
let complained = '';
const readers = new Set<() => void>();

/** Reads the snippets again: after an import. */
export function reloadSnippets() {
  for (const read of readers) read();
}

/** Keeps the snippets of the project on screen; files that cannot be read are said once. */
export function useSnippets(projectId: string, name: string, root: string | null | undefined, visible: boolean) {
  useEffect(() => {
    if (!visible) return undefined;
    let live = true;
    const read = () =>
      void api.snippets(projectId).then(
        ({ snippets, errors }) => {
          if (!live) return;
          shown = { root: root ?? '', name, snippets };
          const problem = errors.join('\n');
          if (problem && problem !== complained) {
            notify.error(
              errors.length === 1
                ? 'A snippets file could not be read'
                : `${errors.length} snippets files could not be read`,
              errors.join(' · '),
              { id: 'snippets' },
            );
          }
          complained = problem;
        },
        (e: unknown) => {
          const problem = errorMessage(e);
          if (live && problem !== complained) notify.error('Couldn’t read your snippets', e, { id: 'snippets' });
          complained = problem;
        },
      );
    read();
    readers.add(read);
    window.addEventListener('focus', read);
    const unwatch = watchFolder(projectId, ({ paths }) => {
      if (paths.some((p) => p.endsWith('.code-snippets'))) read();
    });
    return () => {
      live = false;
      readers.delete(read);
      window.removeEventListener('focus', read);
      unwatch();
    };
  }, [projectId, name, root, visible]);
}

async function insert(view: EditorView, option: Completion, from: number, to: number, body: string, path: string) {
  const before = view.state;
  // The clipboard is read only for a snippet that asks for it: WebKit may ask the user first.
  const clipboard = /\$\{?CLIPBOARD\b/.test(body) ? await navigator.clipboard.readText().catch(() => '') : '';
  if (view.state.doc !== before.doc) return;
  applySnippet(view, option, from, to, body, variablesAt(view.state, from, path, clipboard, shown));
}

/** The snippets for a file, as a completion source. */
export function snippetSource(path: string, language: string): CompletionSource {
  return (context) => {
    const { state, pos, explicit } = context;
    if (shown.snippets.length === 0) return null;
    const line = state.doc.lineAt(pos);
    const typed = line.text.slice(0, pos - line.from);
    if (!explicit) {
      if (!/\S$/.test(typed)) return null;
      // As VS Code: no list in strings and comments unless it is asked for.
      if (/string|comment/i.test(syntaxTree(state).resolveInner(pos, -1).name)) return null;
    }
    const region = regionAt(state.sliceDoc(0, pos), language);
    const matches = matchingSnippets(shown.snippets, typed, region?.language ?? language);
    // One list has one start: the longest prefix under way wins over the loose matches of its last word.
    const from = Math.min(...matches.map((m) => m.from));
    const options = matches
      .filter((m) => m.from === from)
      .map(({ snippet, prefix }): Completion => {
        const { name, description, body } = snippet;
        return {
          label: prefix,
          detail: description ?? name,
          type: 'snippet',
          // A symbol of that very name stays first.
          boost: -1,
          info: () => previewNode(snippetPreview(body)),
          apply: (view, option, start, end) => void insert(view, option, start, end, body, path),
        };
      });
    // Nothing typed yet, or a member's name (`list.map`), which no snippet is.
    if (options.length === 0 || (!explicit && (from === typed.length || typed[from - 1] === '.'))) return null;
    return { from: line.from + from, options };
  };
}
