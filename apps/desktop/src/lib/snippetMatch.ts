import { type EditorState, StateField } from '@codemirror/state';

import type { Snippet } from './api';
import type { Variables } from './snippetSyntax';

/** Which snippets the typing under way may mean, and what VS Code's variables say in them. */

export type Match = { snippet: Snippet; prefix: string; from: number };

/**
 * The snippets `typed` (the line up to the cursor) may be the start of. A prefix of letters matches the word being
 * typed, as loosely as the list filters; one with other characters (`#region`, `for-of`) all it has in common.
 */
export function matchingSnippets(snippets: Snippet[], typed: string, language: string): Match[] {
  const wordStart = typed.length - (/[\p{L}\p{N}_$]*$/u.exec(typed)?.[0].length ?? 0);
  const earliest = typed.length - (/\S*$/.exec(typed)?.[0].length ?? 0);
  const matches: Match[] = [];
  for (const snippet of snippets) {
    if (snippet.languages.length > 0 && !snippet.languages.includes(language)) continue;
    for (const prefix of snippet.prefixes) {
      let from = wordStart;
      for (let at = earliest; at < wordStart; at += 1) {
        const start = typed.slice(at).toLowerCase();
        if (!prefix.toLowerCase().startsWith(start)) continue;
        from = at;
        break;
      }
      matches.push({ snippet, prefix, from });
    }
  }
  return matches;
}

/**
 * What the typing under way replaced, for `$TM_SELECTED_TEXT`: to wrap a selection, its snippet's prefix is typed over
 * it, as in VS Code.
 */
export const overtyped = StateField.define<string>({
  create: () => '',
  update(value, tr) {
    if (!tr.docChanged) return tr.selection ? '' : value;
    if (!tr.isUserEvent('input.type')) return '';
    const { main } = tr.startState.selection;
    return main.empty ? value : tr.startState.sliceDoc(main.from, main.to);
  },
});

/** The editor's comment marks at a place, for `$LINE_COMMENT` and `$BLOCK_COMMENT_START`. */
function commentMarks(state: EditorState, pos: number): { line?: string; block?: { open: string; close: string } } {
  const [marks] = state.languageDataAt<{ line?: string; block?: { open: string; close: string } }>(
    'commentTokens',
    pos,
  );
  return marks ?? {};
}

const two = (n: number) => String(n).padStart(2, '0');
const random = (digits: number, radix: number) =>
  Array.from({ length: digits }, () => Math.floor(Math.random() * radix).toString(radix)).join('');

/** VS Code's snippet variables for a file, at `from` (where the prefix starts). */
export function variablesAt(
  state: EditorState,
  from: number,
  path: string,
  clipboard: string,
  project: { root: string; name: string },
  now = new Date(),
): Variables {
  const file = path.slice(path.lastIndexOf('/') + 1);
  const absolute = path.startsWith('/') || !project.root ? path : `${project.root}/${path}`;
  const folder = absolute.slice(0, Math.max(0, absolute.lastIndexOf('/')));
  const named = (options: Intl.DateTimeFormatOptions) => now.toLocaleDateString('en', options);
  const offset = -now.getTimezoneOffset();
  const values: Record<string, () => string> = {
    TM_SELECTED_TEXT: () => state.field(overtyped, false) ?? '',
    TM_CURRENT_LINE: () => state.doc.lineAt(from).text,
    TM_CURRENT_WORD: () => {
      const word = state.wordAt(from);
      return word ? state.sliceDoc(word.from, word.to) : '';
    },
    TM_LINE_INDEX: () => String(state.doc.lineAt(from).number - 1),
    TM_LINE_NUMBER: () => String(state.doc.lineAt(from).number),
    TM_FILENAME: () => file,
    TM_FILENAME_BASE: () => file.replace(/(.)\.[^.]*$/, '$1'),
    TM_DIRECTORY: () => folder,
    TM_DIRECTORY_BASE: () => folder.slice(folder.lastIndexOf('/') + 1),
    TM_FILEPATH: () => absolute,
    RELATIVE_FILEPATH: () => path,
    WORKSPACE_NAME: () => project.name,
    WORKSPACE_FOLDER: () => project.root,
    CURSOR_INDEX: () => '0',
    CURSOR_NUMBER: () => '1',
    CLIPBOARD: () => clipboard,
    CURRENT_YEAR: () => String(now.getFullYear()),
    CURRENT_YEAR_SHORT: () => two(now.getFullYear() % 100),
    CURRENT_MONTH: () => two(now.getMonth() + 1),
    CURRENT_MONTH_NAME: () => named({ month: 'long' }),
    CURRENT_MONTH_NAME_SHORT: () => named({ month: 'short' }),
    CURRENT_DATE: () => two(now.getDate()),
    CURRENT_DAY_NAME: () => named({ weekday: 'long' }),
    CURRENT_DAY_NAME_SHORT: () => named({ weekday: 'short' }),
    CURRENT_HOUR: () => two(now.getHours()),
    CURRENT_MINUTE: () => two(now.getMinutes()),
    CURRENT_SECOND: () => two(now.getSeconds()),
    CURRENT_SECONDS_UNIX: () => String(Math.floor(now.getTime() / 1000)),
    CURRENT_TIMEZONE_OFFSET: () =>
      `${offset < 0 ? '-' : '+'}${two(Math.floor(Math.abs(offset) / 60))}:${two(Math.abs(offset) % 60)}`,
    RANDOM: () => random(6, 10),
    RANDOM_HEX: () => random(6, 16),
    UUID: () => crypto.randomUUID(),
    LINE_COMMENT: () => commentMarks(state, from).line ?? '',
    BLOCK_COMMENT_START: () => commentMarks(state, from).block?.open ?? '',
    BLOCK_COMMENT_END: () => commentMarks(state, from).block?.close ?? '',
  };
  return (name) => (Object.hasOwn(values, name) ? values[name]?.() : undefined);
}
