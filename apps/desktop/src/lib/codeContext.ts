/**
 * Where the cursor is in a file that mixes languages (HTML, Vue, Svelte, PHP) or in a stylesheet, read from the text:
 * CodeMirror has no Svelte, and a half-typed abbreviation confuses a parser. For Emmet and the snippets.
 */

/** The part of a mixed file the end of `text` is in; null inside a comment. `start` is where that part begins. */
export type Region = { language: string; start: number };

/** Files whose top level is markup. */
const MARKUP = new Set(['html', 'vue', 'svelte', 'php']);

export function regionAt(text: string, fileLanguage: string): Region | null {
  if (!MARKUP.has(fileLanguage)) return { language: fileLanguage, start: 0 };
  // A PHP file is HTML between its `<?php ?>`.
  const markup = fileLanguage === 'php' ? 'html' : fileLanguage;
  const opening = /<!--|<\?(?:php|=)?|<(script|style)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  let start = 0;
  for (let open = opening.exec(text); open; open = opening.exec(text)) {
    const inside = opening.lastIndex;
    const tag = open[1]?.toLowerCase();
    let close = open[0] === '<!--' ? '-->' : '?>';
    if (tag) close = `</${tag}`;
    const end = text.indexOf(close, inside);
    if (end < 0) {
      if (open[0] === '<!--') return null;
      if (!tag) return { language: 'php', start: inside };
      const lang = /\blang\s*=\s*["']?([\w-]+)/i.exec(open[2] ?? '')?.[1]?.toLowerCase();
      return { language: embedded(tag, lang), start: inside };
    }
    start = end;
    opening.lastIndex = end + close.length;
  }
  return { language: markup, start };
}

function embedded(tag: string, lang: string | undefined): string {
  if (tag === 'style') return lang ?? 'css';
  const ids: Record<string, string> = {
    ts: 'typescript',
    typescript: 'typescript',
    tsx: 'typescriptreact',
    jsx: 'javascriptreact',
  };
  return ids[lang ?? ''] ?? 'javascript';
}

/** Whether the end of `text` is between tags, not in one (`<div cl`) nor in a template's `{{ }}` or Svelte's `{ }`. */
export function betweenTags(text: string, language: string): boolean {
  // A tag up to its `>`, past those of its attributes' values (`@click="() => go()"`), or up to the end of the text.
  const tags = /<\/?[a-z!](?:"[^"]*"|'[^']*'|\{[^}]*\}|[^"'{>])*(>|$|["'{][^]*$)/gi;
  for (const [, end] of text.matchAll(tags)) if (end !== '>') return false;
  if (language === 'svelte') return text.lastIndexOf('{') <= text.lastIndexOf('}');
  return text.lastIndexOf('{{') <= text.lastIndexOf('}}');
}

/** At-rules holding rules, not declarations (unless they are nested in a rule). */
const GROUPING = /^@(media|supports|layer|container|document|scope|starting-style|(-\w+-)?keyframes)\b/i;

/**
 * Where the declaration being typed at the end of `text` starts, in a stylesheet: after a `{`, a `;` or a `}` of a
 * rule's block, with nothing else typed but one word. Null in a value, a selector, a string or a comment.
 */
export function declarationAt(text: string, lineComments: boolean): number | null {
  const blocks: boolean[] = [];
  let statement = 0;
  let interpolated = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (char === '/' && (text[i + 1] === '*' || (lineComments && text[i + 1] === '/'))) {
      const line = text[i + 1] === '/';
      const end = text.indexOf(line ? '\n' : '*/', i + 2);
      if (end < 0) return null;
      const blank = !text.slice(statement, i).trim();
      i = line ? end : end + 1;
      if (blank) statement = i + 1;
    } else if (char === '"' || char === "'") {
      let end = i + 1;
      while (end < text.length && text[end] !== char && text[end] !== '\n') end += text[end] === '\\' ? 2 : 1;
      if (end >= text.length) return null;
      i = end;
    } else if (char === '(' && /\burl$/i.test(text.slice(Math.max(0, i - 4), i))) {
      const end = text.indexOf(')', i);
      if (end < 0) return null;
      i = end;
    } else if (char === '{') {
      // `#{$name}` and `@{name}` are values, not blocks.
      if (text[i - 1] === '#' || text[i - 1] === '@') {
        interpolated += 1;
        continue;
      }
      const prelude = text.slice(statement, i).trim();
      blocks.push(GROUPING.test(prelude) ? (blocks.at(-1) ?? false) : true);
      statement = i + 1;
    } else if (char === '}') {
      if (interpolated > 0) {
        interpolated -= 1;
        continue;
      }
      blocks.pop();
      statement = i + 1;
    } else if (char === ';') {
      statement = i + 1;
    }
  }
  if (!blocks.at(-1) || interpolated > 0) return null;
  const typed = text.slice(statement);
  const word = typed.trimStart();
  return /\s/.test(word) ? null : text.length - word.length;
}
