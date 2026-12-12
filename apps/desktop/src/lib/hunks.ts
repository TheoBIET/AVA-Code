// Git hunks in the editor, as lines: the chunks @codemirror/merge finds between two texts turned into the line ranges
// the backend builds a patch from (`scm_hunks.rs`), and narrowed to a selection as VS Code's "Stage selected ranges"
// does. Pure: tested in Node (`hunks.test.ts`).

import { Chunk } from '@codemirror/merge';
import { Text } from '@codemirror/state';

import type { LineChange } from './api';

/** A text as CodeMirror holds it: its lines are what lies between its `\n`, a `\r` before one dropped. */
export function textOf(text: string): Text {
  return Text.of(text.replace(/\r\n/g, '\n').split('\n'));
}

/** The line (from 0) a chunk position falls on; past the end is one past the last line. */
function lineAt(doc: Text, pos: number): number {
  return pos > doc.length ? doc.lines : doc.lineAt(pos).number - 1;
}

/** The lines a chunk covers in one text, from 0, the end excluded (`to` is one past its last line's end, or `from`). */
function span(doc: Text, from: number, to: number): [number, number] {
  const first = lineAt(doc, from);
  if (to <= from) return [first, first];
  return [first, Math.min(doc.lines, doc.lineAt(Math.min(to - 1, doc.length)).number)];
}

/** A chunk of the diff from `a` (the old text) to `b`, as lines. */
export function chunkLines(chunk: Chunk, a: Text, b: Text): LineChange {
  const [oldFrom, oldTo] = span(a, chunk.fromA, chunk.toA);
  const [newFrom, newTo] = span(b, chunk.fromB, chunk.toB);
  return { oldFrom, oldTo, newFrom, newTo };
}

/** Every change from `a` to `b`, as lines. */
export function lineChanges(a: Text, b: Text): LineChange[] {
  return Chunk.build(a, b).map((chunk) => chunkLines(chunk, a, b));
}

export type ChangeKind = 'added' | 'modified' | 'deleted';

export function kindOf(change: LineChange): ChangeKind {
  if (change.newFrom === change.newTo) return 'deleted';
  return change.oldFrom === change.oldTo ? 'added' : 'modified';
}

/**
 * The part of a change on the new text's lines `from` to `to` (from 0, the end excluded), as VS Code narrows a change
 * to a selection: a deletion is taken whole when the selection touches where it was; a change with as many lines on
 * both sides goes line by line; otherwise the selected new lines replace all the old ones. Null when untouched.
 */
export function narrow(change: LineChange, from: number, to: number): LineChange | null {
  if (change.newFrom === change.newTo) {
    // Nothing left of it in the new text: the selection touches the line it was above or the one before.
    const at = change.newFrom;
    return from <= at && to >= at ? change : null;
  }
  const start = Math.max(from, change.newFrom);
  const end = Math.min(to, change.newTo);
  if (start >= end) return null;
  if (change.oldTo - change.oldFrom === change.newTo - change.newFrom) {
    const delta = start - change.newFrom;
    return {
      oldFrom: change.oldFrom + delta,
      oldTo: change.oldFrom + delta + (end - start),
      newFrom: start,
      newTo: end,
    };
  }
  return { oldFrom: change.oldFrom, oldTo: change.oldTo, newFrom: start, newTo: end };
}

/** The changes, narrowed to the selected lines of the new text (ranges of lines from 0, the end excluded). */
export function selectedChanges(changes: LineChange[], ranges: { from: number; to: number }[]): LineChange[] {
  const out: LineChange[] = [];
  for (const change of changes) {
    for (const range of ranges) {
      const part = narrow(change, range.from, range.to);
      if (part && !out.some((c) => c.oldFrom === part.oldFrom && c.newFrom === part.newFrom)) out.push(part);
    }
  }
  return out.sort((x, y) => x.oldFrom - y.oldFrom || x.newFrom - y.newFrom);
}

/** The old text's lines of a change, the ones it removes. */
export function oldLines(a: Text, change: LineChange): string[] {
  const out: string[] = [];
  for (let n = change.oldFrom; n < change.oldTo; n++) if (n < a.lines) out.push(a.line(n + 1).text);
  // The empty piece after a final line break is no line.
  if (change.oldTo === a.lines && a.line(a.lines).text === '' && out.length > 0) out.pop();
  return out;
}
