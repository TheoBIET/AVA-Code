// The 3-way merge editor's side panes (current, incoming): where each conflict's side sits in that version of the
// file, tinted, with an arrow to accept it into the result. Locating is pure (tested in `mergeEditor.test.ts`).

import { type EditorState, type Extension, type Range, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';

/** A conflict's side in a version of the file, by offsets; `index` is the conflict's, in the result. */
export type SideBlock = { index: number; from: number; to: number };

/**
 * Where each block of text sits in `text`, searched in order (a block is looked for after the one before), so
 * repeated lines land on the right occurrence. Null for an empty block or one not found.
 */
export function locateBlocks(text: string, blocks: string[]): ({ from: number; to: number } | null)[] {
  let after = 0;
  return blocks.map((block) => {
    if (block === '') return null;
    const at = text.indexOf(block, after);
    if (at < 0) return null;
    after = at + block.length;
    return { from: at, to: at + block.length };
  });
}

const setBlocks = StateEffect.define<SideBlock[]>();

class AcceptWidget extends WidgetType {
  constructor(
    readonly index: number,
    readonly side: 'current' | 'incoming',
    readonly accept: (index: number) => void,
  ) {
    super();
  }
  override eq(other: AcceptWidget) {
    return other.index === this.index && other.side === this.side;
  }
  override toDOM() {
    const bar = document.createElement('div');
    bar.className = 'cm-merge-side-bar';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = this.side === 'current' ? 'Accept current →' : '← Accept incoming';
    button.title = `Put this side in the result, in place of conflict ${this.index + 1}`;
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      this.accept(this.index);
    });
    bar.append(button);
    return bar;
  }
  override ignoreEvent() {
    return true;
  }
}

function decorate(
  state: EditorState,
  blocks: SideBlock[],
  side: 'current' | 'incoming',
  accept: (index: number) => void,
): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (const block of blocks) {
    if (block.to > state.doc.length) continue;
    const first = state.doc.lineAt(block.from);
    out.push(
      Decoration.widget({ widget: new AcceptWidget(block.index, side, accept), block: true, side: -1 }).range(
        first.from,
      ),
    );
    for (let pos = first.from; pos < block.to;) {
      const line = state.doc.lineAt(pos);
      out.push(Decoration.line({ class: `cm-merge-side-${side}` }).range(line.from));
      pos = line.to + 1;
    }
  }
  return Decoration.set(out, true);
}

const theme = EditorView.theme({
  '.cm-merge-side-current': { backgroundColor: 'color-mix(in oklab, var(--ava-success) 11%, transparent)' },
  '.cm-merge-side-incoming': { backgroundColor: 'color-mix(in oklab, var(--ava-accent) 13%, transparent)' },
  '.cm-merge-side-bar': { padding: '2px 0 1px', fontFamily: 'var(--font-sans)', fontSize: '11.5px' },
  '.cm-merge-side-bar button': {
    background: 'none',
    border: 'none',
    padding: '0 4px',
    color: 'var(--ava-muted)',
    font: 'inherit',
    cursor: 'pointer',
    borderRadius: '4px',
  },
  '.cm-merge-side-bar button:hover': { color: 'var(--ava-fg)', backgroundColor: 'var(--ava-hover)' },
});

/** A side pane's conflict blocks and their Accept arrows; `accept` takes the conflict's index in the result. */
export function mergeSide(side: 'current' | 'incoming', accept: (index: number) => void): Extension {
  const field = StateField.define<{ blocks: SideBlock[]; decorations: DecorationSet }>({
    create: () => ({ blocks: [], decorations: Decoration.none }),
    update: (value, tr) => {
      for (const effect of tr.effects) {
        if (effect.is(setBlocks)) {
          return { blocks: effect.value, decorations: decorate(tr.state, effect.value, side, accept) };
        }
      }
      return value;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
  });
  return [field, theme];
}

/** Shows these blocks in a side pane made with `mergeSide`. */
export function showSideBlocks(view: EditorView, blocks: SideBlock[]) {
  view.dispatch({ effects: setBlocks.of(blocks) });
}
