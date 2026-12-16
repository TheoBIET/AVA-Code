import { type Extension, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';

import { type StoppedException, debugState, subscribeDebug } from './debug';

/** The exception the program stopped on, under its line in the editor: its type, then its message. */
class ExceptionWidget extends WidgetType {
  constructor(
    readonly type: string,
    readonly message: string,
  ) {
    super();
  }
  override eq(other: WidgetType) {
    return other instanceof ExceptionWidget && other.type === this.type && other.message === this.message;
  }
  override toDOM() {
    // The space around is padding of its own: the editor does not measure a widget's margins, and the line numbers
    // below would slip.
    const around = document.createElement('div');
    around.className = 'cm-debug-exception-around';
    const box = document.createElement('div');
    box.className = 'cm-debug-exception';
    box.setAttribute('role', 'alert');
    around.append(box);
    const type = document.createElement('strong');
    type.textContent = this.type;
    box.append(type);
    if (this.message) {
      const message = document.createElement('span');
      message.textContent = this.message;
      box.append(message);
    }
    return around;
  }
}

const show = StateEffect.define<StoppedException | null>();

const field = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(show)) continue;
      const exception = effect.value;
      if (!exception || exception.line < 1 || exception.line > tr.state.doc.lines) return Decoration.none;
      const widget = new ExceptionWidget(exception.type, exception.message);
      return Decoration.set([
        Decoration.widget({ widget, block: true, side: 1 }).range(tr.state.doc.line(exception.line).to),
      ]);
    }
    return value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

const theme = EditorView.baseTheme({
  '.cm-debug-exception-around': { padding: '2px 12px 4px 4px' },
  '.cm-debug-exception': {
    display: 'flex',
    flexDirection: 'column',
    gap: '1px',
    width: 'fit-content',
    minWidth: '260px',
    maxWidth: '90ch',
    padding: '5px 10px',
    borderRadius: '8px',
    background: 'color-mix(in srgb, var(--color-danger) 12%, var(--color-panel))',
    boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--color-danger) 45%, transparent)',
    color: 'var(--color-foreground)',
    fontSize: '12px',
    lineHeight: '17px',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  '.cm-debug-exception strong': { color: 'var(--color-danger)', fontWeight: '600' },
});

export function exceptionLine(projectId: string, path: string): Extension {
  const plugin = ViewPlugin.define((view) => {
    let last: StoppedException | null = null;
    const refresh = () => {
      const s = debugState();
      const here = s.projectId === projectId && s.exception?.path === path ? s.exception : null;
      if (here === last) return;
      last = here;
      // Not inside another update.
      queueMicrotask(() => {
        if (view.dom.isConnected) view.dispatch({ effects: show.of(here) });
        else last = null;
      });
    };
    const unsubscribe = subscribeDebug(refresh);
    queueMicrotask(refresh);
    return { destroy: unsubscribe };
  });
  return [field, plugin, theme];
}
