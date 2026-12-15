import type { Completion, CompletionSource } from '@codemirror/autocomplete';
import { ensureSyntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

import { betweenTags, declarationAt, regionAt } from './codeContext';
import { applySnippet, previewNode, snippetPreview } from './snippetApply';

/**
 * Emmet's abbreviations as completions (`ul>li*3`, `.card`, `m10`), as in VS Code: where markup or a declaration is
 * expected, and nowhere else. What may be an ordinary word (`main`, `color`) comes after every real completion.
 */
type Emmet = typeof import('emmet');

const STYLES = new Set(['css', 'scss', 'less']);
const TAGS = new Set(
  (
    'a abbr address article aside audio b bdi bdo blockquote body button canvas caption cite code col colgroup data ' +
    'datalist dd del details dfn dialog div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head ' +
    'header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript ' +
    'object ol optgroup option output p picture pre progress q rp rt ruby s samp script search section select slot ' +
    'small source span strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr ' +
    'track u ul var video wbr'
  ).split(' '),
);

export type Abbreviation = {
  /** Where it starts and ends in the line or the text given; the end is past the brackets the editor closed. */
  from: number;
  to: number;
  text: string;
  /** In VS Code's snippet syntax. */
  snippet: string;
  /** It may be an ordinary word: offered after the others. */
  word: boolean;
};

/** Emmet's output as a snippet: its text escaped, its fields as tab stops. */
const OUTPUT = {
  'output.text': (text: string) => text.replace(/[\\$}]/g, '\\$&'),
  'output.field': (index: number, placeholder: string) =>
    placeholder ? `\${${index}:${placeholder}}` : `\${${index}}`,
};

function expanded(emmet: Emmet, text: string, type: 'markup' | 'stylesheet', syntax: string): string | null {
  try {
    return emmet.default(text, { type, syntax, options: OUTPUT }) || null;
  } catch {
    // Half typed, or not one.
    return null;
  }
}

/** An operator still waiting for what follows it. */
const UNFINISHED = /[>+^*.#:$(@-]$/;

/**
 * The markup abbreviation ending at `pos` of a line. A plain word counts only when it is a tag (or one of Emmet's
 * own, `btn`) first on its line or right after a tag, and prose ("see p.4", "e.g.") never does.
 */
export function markupAbbreviation(
  emmet: Emmet,
  line: string,
  pos: number,
  syntax: 'html' | 'jsx',
): Abbreviation | null {
  const found = emmet.extract(line, pos, { type: 'markup', lookAhead: true });
  if (!found) return null;
  const { abbreviation: text, start: from, end: to } = found;
  const known = (name: string) =>
    TAGS.has(name) || name in emmet.resolveConfig({ type: 'markup', syntax }).snippets || /^lorem\d*$/.test(name);
  const first = /^\(*([\w:!-]*)/.exec(text)?.[1] ?? '';
  const word = first === text;
  const before = line.slice(0, from).trimEnd();
  const leads = before === '' || before.endsWith('>') || before.endsWith('(');
  // Glued to more text (`i.e.`), it is a word of the prose.
  if (UNFINISHED.test(text) || /[.#]\d/.test(text) || /^[\w.#]/.test(line.slice(to))) return null;
  if (first && !known(first) && (word || !(first.includes('-') || /^[A-Z]/.test(first)))) return null;
  if (!leads && !/[>*[{]/.test(text)) return null;
  const snippet = expanded(emmet, text, 'markup', syntax);
  return snippet ? { from, to, text, snippet, word } : null;
}

let properties: string[] | null = null;

/** The CSS properties Emmet knows, from what its own abbreviations write. */
function cssProperties(emmet: Emmet): string[] {
  const { snippets } = emmet.resolveConfig({ type: 'stylesheet', syntax: 'css' });
  properties ??= Object.values(snippets).flatMap((s) => /^[a-z-]+(?=:|$)/.exec(s)?.[0] ?? []);
  return properties;
}

/** The stylesheet abbreviation that `text`, a declaration being typed, is: `m10`, `df`, `c#f`; null for another. */
export function styleAbbreviation(
  emmet: Emmet,
  text: string,
  syntax: string,
): Omit<Abbreviation, 'from' | 'to'> | null {
  const { snippets } = emmet.resolveConfig({ type: 'stylesheet', syntax: 'css' });
  if (!/^(-?[a-z]|@[a-z]+$)[\w#%.:+!-]*$/i.test(text) || UNFINISHED.test(text)) return null;
  if (text.startsWith('@') && !(text in snippets)) return null;
  const bare = /^[a-z-]+$/i.test(text);
  // A nested rule's selector, in SCSS.
  if (bare && TAGS.has(text) && !(text in snippets)) return null;
  const snippet = expanded(emmet, text, 'stylesheet', syntax);
  // What Emmet does not know, it writes back: `zzz: ;`, and `a:hover` as a value of "hover".
  if (!snippet || snippet.startsWith(`${text}: \${0}`)) return null;
  const [, value] = text.split(':');
  if (value && snippet.includes(`: ${value};`)) return null;
  const word = text.startsWith('@') || (bare && cssProperties(emmet).some((p) => p.startsWith(text)));
  return { text, snippet, word };
}

/**
 * Whether JSX is expected at `pos`: among an element's children, or first in the parentheses of a `return (`, a
 * `=> (`, a `&& (`… where a name of the code (`p.name`) is not an abbreviation.
 */
function expectsJsx(state: EditorState, pos: number): boolean {
  const tree = ensureSyntaxTree(state, pos, 100);
  if (!tree) return false;
  const { name } = tree.resolveInner(pos, 1);
  if (name === 'JSXText' || name === 'JSXElement') return true;
  if (/String|Comment|JSX|Type/.test(name)) return false;
  const before = state.sliceDoc(Math.max(0, pos - 5000), pos);
  if (!/(\breturn|=>|&&|\|\||\?|:|=)\s*\(\s*$/.test(before)) return false;
  const first = /^[\w$]+/.exec(state.sliceDoc(pos, pos + 50))?.[0];
  return (
    !first || !new RegExp(`(?:[(,{]|\\b(?:const|let|var))\\s*${first.replace(/\$/g, '\\$')}\\s*[,)=:}]`).test(before)
  );
}

/** The abbreviation at the cursor of a file, if there can be one there. */
export function abbreviationAt(emmet: Emmet, state: EditorState, pos: number, language: string): Abbreviation | null {
  const line = state.doc.lineAt(pos);
  if (language === 'typescriptreact' || language === 'javascriptreact') {
    const found = markupAbbreviation(emmet, line.text, pos - line.from, 'jsx');
    return found && expectsJsx(state, line.from + found.from) ? shifted(found, line.from) : null;
  }
  const text = state.sliceDoc(0, pos);
  const region = regionAt(text, language);
  if (!region) return null;
  const part = text.slice(region.start);
  if (STYLES.has(region.language)) {
    const start = declarationAt(part, region.language !== 'css');
    const found = start === null ? null : styleAbbreviation(emmet, part.slice(start), region.language);
    return found && start !== null ? { ...found, from: region.start + start, to: pos } : null;
  }
  if (region.language !== 'html' && region.language !== 'vue' && region.language !== 'svelte') return null;
  const found = markupAbbreviation(emmet, line.text, pos - line.from, 'html');
  if (!found) return null;
  const from = line.from + found.from;
  return betweenTags(part.slice(0, from - region.start), region.language) ? shifted(found, line.from) : null;
}

const shifted = (found: Abbreviation, by: number) => ({ ...found, from: found.from + by, to: found.to + by });

/** After every other completion, without a title of its own. */
const LAST = {
  name: 'Emmet',
  rank: 100,
  header: () => {
    const none = document.createElement('span');
    none.hidden = true;
    return none;
  },
};

const LANGUAGES = new Set(['html', 'vue', 'svelte', 'php', 'typescriptreact', 'javascriptreact', ...STYLES]);

/** Emmet for a file of `language`; null when it has no place there. The package loads at the first abbreviation. */
export function emmetSource(language: string, enabled: () => boolean): CompletionSource | null {
  if (!LANGUAGES.has(language)) return null;
  return async (context) => {
    if (!enabled() || !context.matchBefore(/[^\s<;]$/)) return null;
    const emmet = await import('emmet');
    if (context.aborted) return null;
    const found = abbreviationAt(emmet, context.state, context.pos, language);
    if (!found) return null;
    const preview = snippetPreview(found.snippet);
    const option: Completion = {
      label: found.text,
      // A declaration says it all in the list; markup shows beside it.
      displayLabel: preview.includes('\n') || preview.startsWith('<') ? undefined : preview,
      detail: 'Emmet',
      type: 'emmet',
      section: found.word ? LAST : undefined,
      info: () => previewNode(preview),
      apply: (view, completion, from, to) => applySnippet(view, completion, from, to, found.snippet, () => undefined),
    };
    return { from: found.from, to: found.to, options: [option] };
  };
}
