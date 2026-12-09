import { Chunk } from '@codemirror/merge';
import { type Extension, RangeSet, StateEffect, StateField, Text } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  gutter,
} from '@codemirror/view';

type Kind = 'added' | 'modified' | 'deleted';

class ChangeMarker extends GutterMarker {
  constructor(readonly kind: Kind) {
    super();
  }
  override eq(other: GutterMarker) {
    return other instanceof ChangeMarker && other.kind === this.kind;
  }
  override toDOM() {
    const mark = document.createElement('div');
    mark.className = `cm-git-${this.kind}`;
    return mark;
  }
}

const markers = {
  added: new ChangeMarker('added'),
  modified: new ChangeMarker('modified'),
  deleted: new ChangeMarker('deleted'),
};

const gutterTheme = EditorView.baseTheme({
  '.cm-git-gutter .cm-gutterElement': { padding: '0 0 0 2px', width: '5px' },
  '.cm-git-added, .cm-git-modified': { height: '100%', width: '3px', borderRadius: '1px' },
  '.cm-git-added': { background: 'var(--color-success)' },
  '.cm-git-modified': { background: 'var(--color-accent)' },
  '.cm-git-deleted': {
    width: '0',
    height: '0',
    borderLeft: '5px solid var(--color-danger)',
    borderTop: '4px solid transparent',
    borderBottom: '4px solid transparent',
    transform: 'translateY(-4px)',
  },
  '.cm-git-gutter': { cursor: 'pointer' },
  '.cm-inline-blame': {
    color: 'var(--color-faint)',
    marginLeft: '3em',
    pointerEvents: 'none',
    whiteSpace: 'pre',
  },
});

const setMarkers = StateEffect.define<RangeSet<GutterMarker>>();
const markerField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(setMarkers)) return effect.value;
    return tr.docChanged ? value.map(tr.changes) : value;
  },
});

/** The lines added, changed or with lines deleted below, against the staged text. */
function compute(base: Text, doc: Text): RangeSet<GutterMarker> {
  const ranges = [];
  for (const chunk of Chunk.build(base, doc)) {
    if (chunk.fromB === chunk.toB) {
      // Deleted lines: marked on the line they were above.
      const at = Math.min(chunk.fromB, doc.length);
      ranges.push(markers.deleted.range(doc.lineAt(at).from));
      continue;
    }
    const kind: Kind = chunk.fromA === chunk.toA ? 'added' : 'modified';
    const first = doc.lineAt(chunk.fromB).number;
    // A chunk ends at the start of the line after it.
    const last = doc.lineAt(Math.max(chunk.fromB, Math.min(chunk.toB, doc.length) - 1)).number;
    for (let n = first; n <= last; n++) ranges.push(markers[kind].range(doc.line(n).from));
  }
  return RangeSet.of(ranges, true);
}

/**
 * Change bars in the gutter, as VS Code's: green for added lines, blue for changed ones, a red mark where lines went.
 * Compared with the staged text; a click shows the file's changes.
 */
export function gitGutter(base: string, onClick: () => void): Extension {
  const baseText = Text.of(base.split('\n'));
  const refresh = ViewPlugin.fromClass(
    class {
      timer = -1;
      constructor(readonly view: EditorView) {
        this.schedule(0);
      }
      update(update: ViewUpdate) {
        if (update.docChanged) this.schedule(300);
      }
      schedule(delay: number) {
        clearTimeout(this.timer);
        this.timer = window.setTimeout(() => {
          this.view.dispatch({ effects: setMarkers.of(compute(baseText, this.view.state.doc)) });
        }, delay);
      }
      destroy() {
        clearTimeout(this.timer);
      }
    },
  );
  return [
    gutterTheme,
    markerField,
    refresh,
    gutter({
      class: 'cm-git-gutter',
      markers: (view) => view.state.field(markerField),
      domEventHandlers: {
        mousedown: () => {
          onClick();
          return true;
        },
      },
    }),
  ];
}

export type BlameLine = { author: string; time: number; summary: string };

class BlameWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  override eq(other: BlameWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-inline-blame';
    span.textContent = this.text;
    return span;
  }
}

const setBlame = StateEffect.define<DecorationSet>();
const blameField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(setBlame)) return effect.value;
    // Typing hides it: the saved file's lines no longer match.
    return tr.docChanged || tr.selection ? Decoration.none : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function ago(seconds: number): string {
  const days = Math.floor((Date.now() / 1000 - seconds) / 86_400);
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 31) return `${days} days ago`;
  if (days < 365) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

/** Who last changed the cursor's line, faint at its end (`blame` reads it for a line of the file as saved). */
export function inlineBlame(blame: (line: number) => Promise<BlameLine | null>): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      timer = -1;
      asked = 0;
      constructor(readonly view: EditorView) {}
      update(update: ViewUpdate) {
        if (!update.selectionSet && !update.docChanged && !update.focusChanged) return;
        clearTimeout(this.timer);
        const view = this.view;
        if (!view.hasFocus || !view.state.selection.main.empty) return;
        this.timer = window.setTimeout(() => {
          const head = view.state.selection.main.head;
          const line = view.state.doc.lineAt(head);
          const asked = ++this.asked;
          void blame(line.number).then((found) => {
            if (asked !== this.asked || !found || view.state.selection.main.head !== head) return;
            const text = `${found.author}, ${ago(found.time)} · ${found.summary}`;
            const decoration = Decoration.widget({ widget: new BlameWidget(text), side: 1 }).range(line.to);
            view.dispatch({ effects: setBlame.of(Decoration.set([decoration])) });
          });
        }, 400);
      }
      destroy() {
        clearTimeout(this.timer);
      }
    },
  );
  return [gutterTheme, blameField, plugin];
}
