import { type Extension, Prec, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type ViewUpdate, WidgetType, keymap } from '@codemirror/view';

type Ghost = { pos: number; text: string };

const setGhost = StateEffect.define<Ghost | null>();

class GhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  override eq(other: GhostWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-ghost';
    span.textContent = this.text;
    return span;
  }
}

const ghostField = StateField.define<Ghost | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setGhost)) return effect.value;
    return tr.docChanged || tr.selection ? null : value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (ghost) =>
      ghost
        ? Decoration.set([Decoration.widget({ widget: new GhostWidget(ghost.text), side: 1 }).range(ghost.pos)])
        : Decoration.none,
    ),
});

/**
 * Inline suggestions, shown in grey after a pause in typing: Tab takes one, Escape or typing on drops it. `suggest`
 * gets the code before and after the cursor and answers what goes between (empty: nothing).
 */
export function ghostText(suggest: (before: string, after: string) => Promise<string>): Extension {
  const asker = ViewPlugin.fromClass(
    class {
      timer: number | undefined;
      asked = 0;
      constructor(readonly view: EditorView) {}
      update(update: ViewUpdate) {
        if (!update.docChanged || update.transactions.some((t) => t.isUserEvent('input.complete'))) return;
        window.clearTimeout(this.timer);
        const asked = ++this.asked;
        this.timer = window.setTimeout(() => {
          const { state } = this.view;
          const { empty, head } = state.selection.main;
          if (!empty) return;
          suggest(state.sliceDoc(0, head), state.sliceDoc(head)).then(
            (text) => {
              if (asked !== this.asked || !text || this.view.state.selection.main.head !== head) return;
              this.view.dispatch({ effects: setGhost.of({ pos: head, text }) });
            },
            () => {},
          );
        }, 350);
      }
      destroy() {
        window.clearTimeout(this.timer);
      }
    },
  );
  const keys = Prec.highest(
    keymap.of([
      {
        key: 'Tab',
        run: (view) => {
          const ghost = view.state.field(ghostField, false);
          if (!ghost) return false;
          view.dispatch({
            changes: { from: ghost.pos, insert: ghost.text },
            selection: { anchor: ghost.pos + ghost.text.length },
            userEvent: 'input.complete',
          });
          return true;
        },
      },
      {
        key: 'Escape',
        run: (view) => {
          if (!view.state.field(ghostField, false)) return false;
          view.dispatch({ effects: setGhost.of(null) });
          return true;
        },
      },
    ]),
  );
  return [ghostField, asker, keys];
}
