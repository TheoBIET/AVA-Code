import {
  EditorSelection,
  type EditorState,
  type Extension,
  Facet,
  type Range,
  StateEffect,
  StateField,
} from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';

import { runCommand } from './commands';
import { type Conflict, lineDiff, parseConflicts, type Resolution, resolution } from './conflicts';

/** True in the merge editor's result pane: no button to open the merge editor there. */
export const inMergeEditor = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

/** The file's conflicts, read again on every edit. */
const conflictsField = StateField.define<Conflict[]>({
  create: (state) => parseConflicts(state.doc.toString()),
  update: (value, tr) => (tr.docChanged ? parseConflicts(tr.state.doc.toString()) : value),
});

/** The conflicts whose two sides are shown compared, by where they start. */
const toggleCompare = StateEffect.define<number>();
const comparing = StateField.define<Set<number>>({
  create: () => new Set(),
  update(value, tr) {
    let next = value;
    if (tr.docChanged && value.size > 0) {
      next = new Set([...value].map((from) => tr.changes.mapPos(from)));
    }
    for (const e of tr.effects) {
      if (!e.is(toggleCompare)) continue;
      next = new Set(next);
      if (next.has(e.value)) next.delete(e.value);
      else next.add(e.value);
    }
    return next;
  },
});

export function conflictsOf(state: EditorState): Conflict[] {
  return state.field(conflictsField, false) ?? [];
}

/** Resolves the conflict that starts at `from`, as one undoable edit. */
export function resolveAt(view: EditorView, from: number, how: Resolution) {
  const conflict = conflictsOf(view.state).find((c) => c.from === from);
  if (!conflict) return;
  const text = view.state.doc.toString();
  view.dispatch({
    changes: { from: conflict.from, to: conflict.to, insert: resolution(text, conflict, how) },
    selection: EditorSelection.cursor(conflict.from),
    userEvent: 'input.resolve',
  });
  view.focus();
}

/** Moves to the next (1) or previous (-1) conflict, round the file; false when there is none. */
export function goToConflict(view: EditorView, step: 1 | -1): boolean {
  const all = conflictsOf(view.state);
  if (all.length === 0) return false;
  const head = view.state.selection.main.head;
  const target =
    step === 1
      ? (all.find((c) => c.from > head) ?? all[0])
      : ([...all].reverse().find((c) => c.from < head && !(head >= c.from && head < c.to)) ?? all[all.length - 1]);
  if (!target) return false;
  view.dispatch({
    selection: EditorSelection.cursor(target.from),
    effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
  });
  view.focus();
  return true;
}

/** The buttons above a conflict, as VS Code's CodeLens: accept current, incoming, both, compare. */
class Actions extends WidgetType {
  constructor(
    readonly from: number,
    readonly current: string,
    readonly incoming: string,
    readonly hasBase: boolean,
    readonly open: boolean,
  ) {
    super();
  }
  override eq(other: Actions) {
    return (
      other.from === this.from &&
      other.current === this.current &&
      other.incoming === this.incoming &&
      other.hasBase === this.hasBase &&
      other.open === this.open
    );
  }
  override toDOM(view: EditorView) {
    const bar = document.createElement('div');
    bar.className = 'cm-conflict-actions';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Merge conflict');
    const button = (label: string, title: string, run: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.addEventListener('mousedown', (event) => {
        event.preventDefault();
        run();
      });
      return b;
    };
    const dot = () => {
      const s = document.createElement('span');
      s.className = 'cm-conflict-dot';
      s.textContent = '·';
      return s;
    };
    const side = (label: string) => (label ? ` (${label})` : '');
    bar.append(
      button('Accept current', `Keep the current change${side(this.current)}`, () =>
        resolveAt(view, this.from, 'current'),
      ),
      dot(),
      button('Accept incoming', `Keep the incoming change${side(this.incoming)}`, () =>
        resolveAt(view, this.from, 'incoming'),
      ),
      dot(),
      button('Accept both', 'Keep both, the current change first', () => resolveAt(view, this.from, 'both')),
    );
    if (this.hasBase) {
      bar.append(
        dot(),
        button('Accept base', 'Keep the common ancestor', () => resolveAt(view, this.from, 'base')),
      );
    }
    bar.append(
      dot(),
      button(this.open ? 'Hide comparison' : 'Compare', 'Compare the two changes line by line', () =>
        view.dispatch({ effects: toggleCompare.of(this.from) }),
      ),
    );
    if (!view.state.facet(inMergeEditor)) {
      bar.append(
        dot(),
        button('Open in merge editor', 'Current, result and incoming side by side', () =>
          runCommand('openMergeEditor'),
        ),
      );
    }
    return bar;
  }
  override ignoreEvent() {
    return true;
  }
}

/** The two sides compared, line by line, under the conflict. */
class Comparison extends WidgetType {
  constructor(
    readonly current: string,
    readonly incoming: string,
  ) {
    super();
  }
  override eq(other: Comparison) {
    return other.current === this.current && other.incoming === this.incoming;
  }
  override toDOM() {
    const box = document.createElement('div');
    box.className = 'cm-conflict-compare';
    for (const line of lineDiff(this.current, this.incoming)) {
      const row = document.createElement('div');
      row.className = `cm-conflict-compare-${line.kind}`;
      row.textContent = `${{ same: ' ', removed: '−', added: '+' }[line.kind]} ${line.text}`;
      box.append(row);
    }
    return box;
  }
}

function decorate(state: EditorState): DecorationSet {
  const all = conflictsOf(state);
  if (all.length === 0) return Decoration.none;
  const open = state.field(comparing);
  const doc = state.doc;
  const out: Range<Decoration>[] = [];
  const lines = (part: { from: number; to: number }, cls: string) => {
    if (part.to <= part.from) return;
    for (let pos = part.from; pos < part.to;) {
      const line = doc.lineAt(pos);
      out.push(Decoration.line({ class: cls }).range(line.from));
      pos = line.to + 1;
    }
  };
  for (const c of all) {
    out.push(
      Decoration.widget({
        widget: new Actions(c.from, c.current.label, c.incoming.label, c.base !== null, open.has(c.from)),
        block: true,
        side: -1,
      }).range(c.from),
    );
    for (const [i, m] of c.markers.entries()) {
      let kind = 'separator';
      if (i === 0) kind = 'current';
      if (i === c.markers.length - 1) kind = 'incoming';
      out.push(Decoration.line({ class: `cm-conflict-marker cm-conflict-marker-${kind}` }).range(m.from));
    }
    lines(c.current, 'cm-conflict-current');
    if (c.base) lines(c.base, 'cm-conflict-base');
    lines(c.incoming, 'cm-conflict-incoming');
    if (open.has(c.from)) {
      const text = state.doc;
      const last = c.markers[c.markers.length - 1];
      if (last) {
        out.push(
          Decoration.widget({
            widget: new Comparison(
              text.sliceString(c.current.from, c.current.to),
              text.sliceString(c.incoming.from, c.incoming.to),
            ),
            block: true,
            side: 1,
          }).range(last.to),
        );
      }
    }
  }
  return Decoration.set(out, true);
}

const decorations = StateField.define<DecorationSet>({
  create: decorate,
  update: (value, tr) => (tr.docChanged || tr.effects.some((e) => e.is(toggleCompare)) ? decorate(tr.state) : value),
  provide: (field) => EditorView.decorations.from(field),
});

const theme = EditorView.theme({
  '.cm-conflict-current': { backgroundColor: 'color-mix(in oklab, var(--ava-success) 11%, transparent)' },
  '.cm-conflict-incoming': { backgroundColor: 'color-mix(in oklab, var(--ava-accent) 13%, transparent)' },
  '.cm-conflict-base': { backgroundColor: 'color-mix(in oklab, var(--ava-faint) 12%, transparent)' },
  '.cm-conflict-marker': { color: 'var(--ava-faint)', fontStyle: 'italic' },
  '.cm-conflict-marker-current': { backgroundColor: 'color-mix(in oklab, var(--ava-success) 24%, transparent)' },
  '.cm-conflict-marker-incoming': { backgroundColor: 'color-mix(in oklab, var(--ava-accent) 26%, transparent)' },
  '.cm-conflict-marker-separator': { backgroundColor: 'color-mix(in oklab, var(--ava-faint) 14%, transparent)' },
  '.cm-conflict-actions': {
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
    padding: '2px 0 1px',
    fontFamily: 'var(--font-sans)',
    fontSize: '11.5px',
    color: 'var(--ava-faint)',
  },
  '.cm-conflict-actions button': {
    background: 'none',
    border: 'none',
    padding: '0 3px',
    color: 'var(--ava-muted)',
    font: 'inherit',
    cursor: 'pointer',
    borderRadius: '4px',
  },
  '.cm-conflict-actions button:hover': { color: 'var(--ava-fg)', backgroundColor: 'var(--ava-hover)' },
  '.cm-conflict-dot': { color: 'var(--ava-faint)' },
  '.cm-conflict-compare': {
    margin: '2px 0 6px',
    padding: '4px 0',
    borderRadius: '6px',
    backgroundColor: 'var(--ava-window)',
    boxShadow: 'inset 0 0 0 1px var(--ava-border)',
    whiteSpace: 'pre',
  },
  '.cm-conflict-compare > div': { padding: '0 10px' },
  '.cm-conflict-compare-removed': {
    backgroundColor: 'color-mix(in oklab, var(--ava-danger) 12%, transparent)',
  },
  '.cm-conflict-compare-added': { backgroundColor: 'color-mix(in oklab, var(--ava-success) 12%, transparent)' },
  '.cm-conflict-compare-same': { color: 'var(--ava-muted)' },
});

/** Merge conflicts in the editor: each side tinted, its actions above it, a comparison on demand. */
export function mergeConflicts(): Extension {
  return [conflictsField, comparing, decorations, theme];
}
