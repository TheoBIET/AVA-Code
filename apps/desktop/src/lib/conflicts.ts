// Git's merge conflicts in a file's text: the blocks between `<<<<<<<`, `|||||||` (diff3's base), `=======` and
// `>>>>>>>`, and what accepting a side leaves. Pure: tested in Node (`conflicts.test.ts`), drawn by `conflictView.ts`.

/** A line of the text: where it starts and ends (without its line break), from 0. */
type Line = { from: number; to: number; text: string };

/** One conflict, by offsets in the text. Each side runs from the line after its marker to the next marker's start. */
export type Conflict = {
  /** The `<<<<<<<` line's start. */
  from: number;
  /** The end of the `>>>>>>>` line, its line break included when there is one. */
  to: number;
  current: { from: number; to: number; label: string };
  /** diff3's common ancestor, when the conflict style shows it. */
  base: { from: number; to: number; label: string } | null;
  incoming: { from: number; to: number; label: string };
  /** The marker lines, for drawing them: `<<<<<<<`, `|||||||`, `=======`, `>>>>>>>`. */
  markers: { from: number; to: number }[];
};

function lines(text: string): Line[] {
  const out: Line[] = [];
  let from = 0;
  while (from <= text.length) {
    const end = text.indexOf('\n', from);
    const to = end < 0 ? text.length : end;
    out.push({ from, to, text: text.slice(from, to).replace(/\r$/, '') });
    if (end < 0) break;
    from = end + 1;
  }
  return out;
}

/** A marker is seven of its character at the line's start, then a space or the line's end (git's default size). */
function marker(line: string, char: '<' | '|' | '=' | '>'): string | null {
  const seven = char.repeat(7);
  if (!line.startsWith(seven)) return null;
  const rest = line.slice(7);
  if (char === '=') return rest.trim() === '' ? '' : null;
  if (rest === '') return '';
  return rest.startsWith(' ') ? rest.slice(1) : null;
}

/**
 * The conflicts in the text, in order. A start marker inside an unfinished conflict starts over from it (the outer one
 * was broken); a conflict never closed is left out; `=======` outside a conflict is just text.
 */
export function parseConflicts(text: string): Conflict[] {
  if (!text.includes('<<<<<<<')) return [];
  const out: Conflict[] = [];
  type Open = {
    start: Line;
    label: string;
    base: { line: Line; label: string } | null;
    separator: Line | null;
  };
  let open: Open | null = null;
  const all = lines(text);
  for (const line of all) {
    const start = marker(line.text, '<');
    if (start !== null) {
      open = { start: line, label: start, base: null, separator: null };
      continue;
    }
    if (!open) continue;
    if (!open.separator) {
      const base = marker(line.text, '|');
      if (base !== null && !open.base) {
        open.base = { line, label: base };
        continue;
      }
      if (marker(line.text, '=') !== null) open.separator = line;
      continue;
    }
    const end = marker(line.text, '>');
    if (end === null) continue;
    const after = (l: Line) => Math.min(l.to + 1, text.length);
    const lineEnd = after(line);
    const currentEnd = open.base ? open.base.line.from : open.separator.from;
    out.push({
      from: open.start.from,
      to: lineEnd,
      current: { from: after(open.start), to: Math.max(after(open.start), currentEnd), label: open.label },
      base: open.base
        ? {
            from: after(open.base.line),
            to: Math.max(after(open.base.line), open.separator.from),
            label: open.base.label,
          }
        : null,
      incoming: { from: after(open.separator), to: Math.max(after(open.separator), line.from), label: end },
      markers: [open.start, ...(open.base ? [open.base.line] : []), open.separator, line].map((l) => ({
        from: l.from,
        to: l.to,
      })),
    });
    open = null;
  }
  return out;
}

export type Resolution = 'current' | 'incoming' | 'both' | 'base' | 'none';

/** What a conflict becomes once resolved: one side, both (current first), the base, or nothing. */
export function resolution(text: string, conflict: Conflict, how: Resolution): string {
  const slice = (part: { from: number; to: number } | null) => (part ? text.slice(part.from, part.to) : '');
  const current = slice(conflict.current);
  const incoming = slice(conflict.incoming);
  let out = '';
  if (how === 'current') out = current;
  else if (how === 'incoming') out = incoming;
  else if (how === 'base') out = slice(conflict.base);
  else if (how === 'both') out = current && !current.endsWith('\n') ? `${current}\n${incoming}` : current + incoming;
  // The block ended without a line break (the file's last line): the text keeps ending as it did.
  if (!text.slice(conflict.from, conflict.to).endsWith('\n') && out.endsWith('\n')) out = out.slice(0, -1);
  return out;
}

/** The text with one conflict resolved. */
export function resolveConflict(text: string, conflict: Conflict, how: Resolution): string {
  return text.slice(0, conflict.from) + resolution(text, conflict, how) + text.slice(conflict.to);
}

/** The text with every conflict resolved the same way. */
export function resolveAll(text: string, how: Resolution): string {
  let out = text;
  // From the last, so the offsets of the others stay right.
  for (const conflict of parseConflicts(text).reverse()) out = resolveConflict(out, conflict, how);
  return out;
}

/** A line diff of two texts (the two sides of a conflict): kept, removed and added lines, in order. */
export function lineDiff(a: string, b: string): { kind: 'same' | 'removed' | 'added'; text: string }[] {
  const x = a.replace(/\n$/, '').split('\n');
  const y = b.replace(/\n$/, '').split('\n');
  if (a === '') x.length = 0;
  if (b === '') y.length = 0;
  // Longest common subsequence: conflict blocks are short.
  const table = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      const row = table[i];
      if (!row) continue;
      row[j] = x[i] === y[j] ? (table[i + 1]?.[j + 1] ?? 0) + 1 : Math.max(table[i + 1]?.[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const out: { kind: 'same' | 'removed' | 'added'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      out.push({ kind: 'same', text: x[i] ?? '' });
      i++;
      j++;
    } else if (j < y.length && (i >= x.length || (table[i]?.[j + 1] ?? 0) >= (table[i + 1]?.[j] ?? 0))) {
      out.push({ kind: 'added', text: y[j] ?? '' });
      j++;
    } else {
      out.push({ kind: 'removed', text: x[i] ?? '' });
      i++;
    }
  }
  return out;
}
