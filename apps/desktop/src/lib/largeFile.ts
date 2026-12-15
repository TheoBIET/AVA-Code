/**
 * Files too heavy for the editor's extras: over 4 MB, or with a very long line (a minified bundle, a data dump). They
 * open as plain text, without colours, language server, ghost text, git marks, linters or indent guides, and their
 * text leaves the editor only at a pause in typing (`useEditor`'s `editLater`): as one string, 30 MB take a while.
 */
const LARGE = 4 * 1024 * 1024;
const LONG_LINE = 50_000;

/** The size over which `code.rs` does not open a file (`MAX_SIZE`). */
export const MAX_OPENED = 50 * 1024 * 1024;

/** Why a text opens as plain text, in the few words the path's row has; null for a text like any other. */
export function plainReason(text: string | null | undefined): string | null {
  if (!text) return null;
  if (text.length > LARGE) return 'Large file';
  for (let from = 0; from < text.length;) {
    const end = text.indexOf('\n', from);
    if ((end < 0 ? text.length : end) - from > LONG_LINE) return 'Very long lines';
    if (end < 0) break;
    from = end + 1;
  }
  return null;
}

/** The first `count` lines of a text, without splitting all of it. */
export function firstLines(text: string, count: number): string[] {
  let end = -1;
  for (let n = 0; n < count; n += 1) {
    end = text.indexOf('\n', end + 1);
    if (end < 0) return text.split('\n');
  }
  return text.slice(0, end).split('\n');
}
