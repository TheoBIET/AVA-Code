// Review threads inside the Code tab's diff view (a pull request's file in AVA's dialog): a gutter where a click on a
// line starts a comment ("+" where one may go, a dot where a thread is), and slots under lines that the dialog fills
// with its React threads through portals. Lines of the new text; a removed line's thread sits where the removal shows.

import { getChunks, getOriginalDoc } from '@codemirror/merge';
import { type EditorState, type Extension, type Range, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, GutterMarker, WidgetType, gutter } from '@codemirror/view';

/** A slot under a line of the new text (or above it: `before`, for a removed line's thread). */
export type ThreadSlot = { key: string; line: number; before: boolean };

/** Where the dialog's React puts a slot's content: told when a slot's element comes and goes. */
export type SlotHost = {
  mount: (key: string, element: HTMLElement) => void;
  unmount: (key: string, element: HTMLElement) => void;
};

export const setThreadSlots = StateEffect.define<ThreadSlot[]>();

class SlotWidget extends WidgetType {
  constructor(
    readonly key: string,
    readonly host: SlotHost,
  ) {
    super();
  }

  override eq(other: SlotWidget) {
    return other.key === this.key;
  }

  toDOM() {
    const element = document.createElement('div');
    element.className = 'cm-review-slot';
    this.host.mount(this.key, element);
    return element;
  }

  override destroy(element: HTMLElement) {
    this.host.unmount(this.key, element);
  }

  // Typing and clicking in a thread are React's, not the editor's.
  override ignoreEvent() {
    return true;
  }

  override get estimatedHeight() {
    return 96;
  }
}

function decorations(state: EditorState, slots: ThreadSlot[], host: SlotHost): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const slot of slots) {
    if (slot.line < 1 || slot.line > state.doc.lines) continue;
    const line = state.doc.line(slot.line);
    ranges.push(
      Decoration.widget({
        widget: new SlotWidget(slot.key, host),
        block: true,
        side: slot.before ? -1 : 1,
      }).range(slot.before ? line.from : line.to),
    );
  }
  return Decoration.set(ranges, true);
}

class LineMark extends GutterMarker {
  constructor(readonly kind: 'add' | 'thread') {
    super();
  }

  override eq(other: LineMark) {
    return other.kind === this.kind;
  }

  override toDOM() {
    const element = document.createElement('span');
    element.className = `cm-review-mark cm-review-${this.kind}`;
    element.textContent = this.kind === 'add' ? '+' : '●';
    return element;
  }
}

const ADD = new LineMark('add');
const THREAD = new LineMark('thread');

/**
 * The threads' slots and the comment gutter. `canComment` says whether a line of the new text takes a comment,
 * `marked` the lines that have a thread, `onAdd` starts one; read at each call, so they may change.
 */
export function reviewThreads(
  host: SlotHost,
  lines: { canComment: (line: number) => boolean; marked: () => ReadonlySet<number>; onAdd: (line: number) => void },
): Extension {
  const field = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      for (const effect of tr.effects) if (effect.is(setThreadSlots)) return decorations(tr.state, effect.value, host);
      return value.map(tr.changes);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return [
    field,
    gutter({
      class: 'cm-review-gutter',
      lineMarker(view, block) {
        const line = view.state.doc.lineAt(block.from).number;
        if (lines.marked().has(line)) return THREAD;
        return lines.canComment(line) ? ADD : null;
      },
      lineMarkerChange: (update) => update.transactions.some((tr) => tr.effects.some((e) => e.is(setThreadSlots))),
      initialSpacer: () => ADD,
      domEventHandlers: {
        mousedown(view, block) {
          const line = view.state.doc.lineAt(block.from).number;
          if (!lines.canComment(line)) return false;
          lines.onAdd(line);
          return true;
        },
      },
    }),
    EditorView.theme({
      '.cm-review-gutter': { width: '16px', cursor: 'pointer' },
      '.cm-review-mark': { display: 'block', textAlign: 'center', fontSize: '11px', lineHeight: 'inherit' },
      '.cm-review-add': { opacity: '0', color: 'var(--color-accent-text)' },
      '.cm-gutterElement:hover .cm-review-add': { opacity: '1' },
      '.cm-review-thread': { color: 'var(--color-accent-text)', fontSize: '8px' },
      '.cm-review-slot': {
        whiteSpace: 'normal',
        padding: '6px 12px 8px 4px',
        cursor: 'auto',
        fontFamily: 'var(--font-sans)',
        fontSize: '13px',
        lineHeight: '1.5',
      },
    }),
    // A review reads the whole line, and a thread fits the view's width.
    EditorView.lineWrapping,
  ];
}

/** The chunks of the diff view, or none when the editor shows no diff. */
function chunksOf(state: EditorState) {
  return getChunks(state)?.chunks ?? [];
}

/** An unchanged line's number in the old text; null for an added or changed one. */
export function oldLineOf(state: EditorState, line: number): number | null {
  const original = getOriginalDoc(state);
  const pos = state.doc.line(line).from;
  let posA = pos;
  for (const chunk of chunksOf(state)) {
    if (pos >= chunk.fromB && pos < chunk.toB) return null;
    if (chunk.toB <= pos) posA = pos - chunk.toB + chunk.toA;
  }
  if (posA > original.length) return null;
  return original.lineAt(posA).number;
}

/** Where a line of the old text shows in the new one: the line a removed line's thread goes above, or after. */
export function newPlaceOf(state: EditorState, oldLine: number): { line: number; before: boolean } | null {
  const original = getOriginalDoc(state);
  if (oldLine < 1 || oldLine > original.lines) return null;
  const posA = original.line(oldLine).from;
  const doc = state.doc;
  let posB = posA;
  for (const chunk of chunksOf(state)) {
    if (posA >= chunk.fromA && posA < chunk.toA) {
      return { line: doc.lineAt(Math.min(chunk.fromB, doc.length)).number, before: true };
    }
    if (chunk.toA <= posA) posB = posA - chunk.toA + chunk.toB;
  }
  return { line: doc.lineAt(Math.min(posB, doc.length)).number, before: false };
}
