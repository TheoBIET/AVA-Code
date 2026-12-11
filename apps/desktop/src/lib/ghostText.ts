import { type EditorState, type Extension, Prec, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type ViewUpdate, WidgetType, keymap } from '@codemirror/view';

/** A provider's suggestion: `text` replaces the document from `from` to `to` (the cursor between them). */
export type Suggestion = { from: number; to: number; text: string; item?: unknown };

/** Where ghost text comes from, read at each pause in typing: none means no ghost text. */
export type GhostSource = {
  /** Milliseconds of pause before asking. */
  delay: number;
  /** The suggestions at `pos`; `invoked` when asked for with ⌥\ rather than by typing. */
  suggest: (state: EditorState, pos: number, invoked: boolean) => Promise<Suggestion[]>;
  onShow?: (suggestion: Suggestion) => void;
  onAccept?: (suggestion: Suggestion) => void;
};

/** One suggestion as the cursor sees it: `insert` goes at the cursor in place of the text up to `to`. */
type Option = { insert: string; shown: string; to: number; suggestion: Suggestion };
type Ghost = { pos: number; options: Option[]; index: number };

const setGhost = StateEffect.define<Ghost | null>();

/** The suggestions that fit the document at `pos`: what each adds at the cursor, and what shows in grey. */
export function optionsAt(state: EditorState, pos: number, suggestions: Suggestion[]): Option[] {
  const seen = new Set<string>();
  const options: Option[] = [];
  for (const suggestion of suggestions) {
    const { from, to, text } = suggestion;
    if (from > pos || to < pos || to > state.doc.length) continue;
    const typed = state.sliceDoc(from, pos);
    if (!text.startsWith(typed)) continue;
    const insert = text.slice(typed.length);
    // The rest of the line it rewrites the same way (a closing bracket) stays as it is on screen.
    const kept = state.sliceDoc(pos, to);
    const shown = kept && insert.endsWith(kept) ? insert.slice(0, insert.length - kept.length) : insert;
    if (!shown.trim() || seen.has(insert)) continue;
    seen.add(insert);
    options.push({ insert, shown, to, suggestion });
  }
  return options;
}

class GhostWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly label: string | null,
  ) {
    super();
  }
  override eq(other: GhostWidget) {
    return other.text === this.text && other.label === this.label;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-ghost';
    span.textContent = this.text;
    if (this.label) {
      const count = document.createElement('span');
      count.className = 'cm-ghost-count';
      count.textContent = this.label;
      span.append(count);
    }
    return span;
  }
}

const ghostField = StateField.define<Ghost | null>({
  create: () => null,
  update(ghost, tr) {
    for (const effect of tr.effects) if (effect.is(setGhost)) return effect.value;
    if (!ghost) return null;
    if (tr.docChanged) {
      // Typing what the suggestion says keeps it, shortened; anything else drops it.
      const changes: { from: number; to: number; text: string }[] = [];
      tr.changes.iterChanges((from, to, _fromB, _toB, inserted) =>
        changes.push({ from, to, text: inserted.toString() }),
      );
      const [change] = changes;
      if (changes.length !== 1 || !change || change.from !== ghost.pos || change.to !== ghost.pos) return null;
      const { text } = change;
      if (!text) return null;
      const options = ghost.options
        .filter((o) => o.shown.startsWith(text) && o.shown.length > text.length)
        .map((o) => ({
          ...o,
          insert: o.insert.slice(text.length),
          shown: o.shown.slice(text.length),
          to: tr.changes.mapPos(o.to, 1),
        }));
      if (options.length === 0) return null;
      const pos = ghost.pos + text.length;
      if (tr.state.selection.main.head !== pos) return null;
      return { pos, options, index: Math.min(ghost.index, options.length - 1) };
    }
    return tr.selection ? null : ghost;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (ghost) => {
      const option = ghost?.options[ghost.index];
      if (!ghost || !option) return Decoration.none;
      const label = ghost.options.length > 1 ? ` ${ghost.index + 1}/${ghost.options.length}` : null;
      return Decoration.set([
        Decoration.widget({ widget: new GhostWidget(option.shown, label), side: 1 }).range(ghost.pos),
      ]);
    }),
});

/**
 * Inline suggestions, shown in grey after a pause in typing: Tab takes one, Escape or typing something else drops it,
 * ⌥] and ⌥[ go through them, ⌥\ asks for them. An answer that comes after the document or the cursor moved on is
 * dropped. `source` is read each time: none, no ghost text.
 */
export function ghostText(source: () => GhostSource | undefined): Extension {
  let shown: Suggestion | null = null;
  const asker = ViewPlugin.fromClass(
    class {
      timer: number | undefined;
      asked = 0;
      constructor(readonly view: EditorView) {}
      update(update: ViewUpdate) {
        const ghost = update.state.field(ghostField, false);
        const option = ghost?.options[ghost.index];
        if (option && option.suggestion !== shown) {
          shown = option.suggestion;
          source()?.onShow?.(option.suggestion);
        }
        if (!update.docChanged || update.transactions.some((t) => t.isUserEvent('input.complete'))) return;
        // Typing along a suggestion keeps it: no need to ask again.
        if (ghost) return;
        this.ask(false);
      }
      ask(invoked: boolean) {
        window.clearTimeout(this.timer);
        const asked = ++this.asked;
        const from = source();
        if (!from) return;
        this.timer = window.setTimeout(
          () => {
            const { state } = this.view;
            const { empty, head } = state.selection.main;
            if (!empty || state.selection.ranges.length > 1) return;
            from.suggest(state, head, invoked).then(
              (suggestions) => {
                const now = this.view.state;
                if (asked !== this.asked || now.doc !== state.doc || now.selection.main.head !== head) return;
                const options = optionsAt(now, head, suggestions);
                if (options.length > 0) this.view.dispatch({ effects: setGhost.of({ pos: head, options, index: 0 }) });
              },
              () => {},
            );
          },
          invoked ? 0 : from.delay,
        );
      }
      destroy() {
        window.clearTimeout(this.timer);
        this.asked++;
      }
    },
  );
  const cycle = (step: number) => (view: EditorView) => {
    const ghost = view.state.field(ghostField, false);
    if (!ghost || ghost.options.length < 2) return false;
    const index = (ghost.index + step + ghost.options.length) % ghost.options.length;
    view.dispatch({ effects: setGhost.of({ ...ghost, index }) });
    return true;
  };
  const keys = Prec.highest(
    keymap.of([
      {
        key: 'Tab',
        run: (view) => {
          const ghost = view.state.field(ghostField, false);
          const option = ghost?.options[ghost.index];
          if (!ghost || !option) return false;
          view.dispatch({
            changes: { from: ghost.pos, to: option.to, insert: option.insert },
            selection: { anchor: ghost.pos + option.insert.length },
            userEvent: 'input.complete',
            scrollIntoView: true,
          });
          source()?.onAccept?.(option.suggestion);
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
      { key: 'Alt-]', run: cycle(1) },
      { key: 'Alt-[', run: cycle(-1) },
      {
        key: 'Alt-\\',
        run: (view) => {
          if (!source()) return false;
          view.plugin(asker)?.ask(true);
          return true;
        },
      },
    ]),
  );
  return [ghostField, asker, keys];
}
