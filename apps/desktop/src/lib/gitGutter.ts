import {
  EditorSelection,
  type EditorState,
  type Extension,
  RangeSet,
  StateEffect,
  StateField,
  type Text,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  showTooltip,
  type Tooltip,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  gutter,
} from '@codemirror/view';

import type { LineChange, ScmBlame } from './api';
import { type ChangeKind, kindOf, lineChanges, oldLines, textOf } from './hunks';

class ChangeMarker extends GutterMarker {
  constructor(readonly kind: ChangeKind) {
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

export const gutterTheme = EditorView.baseTheme({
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
  // The peek under a change: its old lines and new ones, and what to do with it.
  '.cm-git-peek': {
    position: 'sticky',
    boxSizing: 'border-box',
    margin: '4px 0 6px',
    borderRadius: '8px',
    backgroundColor: 'var(--color-window)',
    boxShadow: 'inset 0 0 0 1px var(--color-border-strong)',
    overflow: 'hidden',
    fontFamily: 'var(--font-sans)',
  },
  '.cm-git-peek-bar': {
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
    height: '28px',
    padding: '0 4px 0 10px',
    fontSize: '11.5px',
    color: 'var(--color-muted)',
    borderBottom: '1px solid var(--color-border)',
  },
  '.cm-git-peek-title': { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis' },
  '.cm-git-peek-kind': { fontWeight: '500', color: 'var(--color-foreground)' },
  '.cm-git-peek-bar button': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    height: '22px',
    padding: '0 7px',
    border: 'none',
    borderRadius: '6px',
    background: 'none',
    color: 'var(--color-muted)',
    font: 'inherit',
    cursor: 'pointer',
  },
  '.cm-git-peek-bar button:hover': { color: 'var(--color-foreground)', backgroundColor: 'var(--color-hover)' },
  '.cm-git-peek-bar button:disabled': { opacity: '0.5', cursor: 'default' },
  '.cm-git-peek-bar button.cm-git-peek-icon': { width: '22px', padding: '0', justifyContent: 'center' },
  '.cm-git-peek-bar svg': { width: '14px', height: '14px' },
  '.cm-git-peek-diff': {
    padding: '4px 0',
    fontFamily: 'var(--font-mono)',
    whiteSpace: 'pre',
    overflowX: 'auto',
    maxHeight: '16em',
    overflowY: 'auto',
  },
  '.cm-git-peek-diff > div': { padding: '0 10px' },
  '.cm-git-peek-removed': { backgroundColor: 'color-mix(in oklab, var(--color-danger) 13%, transparent)' },
  '.cm-git-peek-added': { backgroundColor: 'color-mix(in oklab, var(--color-success) 12%, transparent)' },
  '.cm-git-peek-sign': { display: 'inline-block', width: '1.5em', color: 'var(--color-faint)', userSelect: 'none' },
  // Blame on demand: the commit behind the cursor's line.
  '.cm-git-blame-card': {
    padding: '8px 10px',
    maxWidth: '420px',
    fontFamily: 'var(--font-sans)',
    fontSize: '12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  '.cm-git-blame-head': { display: 'flex', gap: '6px', alignItems: 'baseline', color: 'var(--color-muted)' },
  '.cm-git-blame-author': { color: 'var(--color-foreground)', fontWeight: '500' },
  '.cm-git-blame-hash': { fontFamily: 'var(--font-mono)', fontSize: '11px', color: 'var(--color-faint)' },
  '.cm-git-blame-summary': { color: 'var(--color-foreground)' },
  '.cm-git-blame-actions': { display: 'flex', gap: '4px', marginTop: '2px' },
  '.cm-git-blame-actions button': {
    border: 'none',
    borderRadius: '6px',
    padding: '2px 7px',
    background: 'var(--color-hover)',
    color: 'var(--color-foreground)',
    font: 'inherit',
    cursor: 'pointer',
  },
  '.cm-git-blame-actions button:hover': { background: 'var(--color-active)' },
});

/** What the gutter does beyond drawing: stage a change, open the file's changes. Read when used, so always current. */
export type GitActions = {
  /** Stages one change of the editor's text against the staged one; null when it cannot (a file not saved yet…). */
  stage: ((change: LineChange, text: string) => Promise<void>) | null;
  onChanges: () => void;
};

/** The staged text and the changes from it to the editor's, found again a moment after each edit. */
type Diff = { base: Text; changes: LineChange[] };

const setDiff = StateEffect.define<Diff>();
const diffField = StateField.define<Diff | null>({
  create: () => null,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(setDiff)) return effect.value;
    return value;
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

/** The changes from the staged text to the editor's, as last found; null without the gutter. */
export function gutterChanges(state: EditorState): LineChange[] | null {
  return state.field(diffField, false)?.changes ?? null;
}

/** Where a change starts in the editor's text: its first new line, or the line its old lines were above. */
function startOf(doc: Text, change: LineChange): number {
  const line = Math.min(Math.max(change.newFrom, 0), doc.lines - 1);
  return doc.line(line + 1).from;
}

/** The lines added, changed or with lines deleted below, against the staged text. */
function markersOf(changes: LineChange[], doc: Text): RangeSet<GutterMarker> {
  const ranges = [];
  for (const change of changes) {
    const kind = kindOf(change);
    if (kind === 'deleted') {
      // Deleted lines: marked on the line they were above (the last line when they ended the file).
      ranges.push(markers.deleted.range(startOf(doc, change)));
      continue;
    }
    const last = Math.min(change.newTo, doc.lines);
    for (let n = change.newFrom + 1; n <= last; n++) ranges.push(markers[kind].range(doc.line(n).from));
  }
  return RangeSet.of(ranges, true);
}

/** The change on a line of the editor's text (from 1), if any: a deletion counts on the line below it. */
function changeAtLine(changes: LineChange[], line: number, doc: Text): number {
  return changes.findIndex((c) => {
    if (c.newFrom === c.newTo) return Math.min(c.newFrom, doc.lines - 1) + 1 === line;
    return line > c.newFrom && line <= c.newTo;
  });
}

// The peek: which change it shows, by where that change starts (moved along with edits).
const setPeek = StateEffect.define<number | null>();
const peekField = StateField.define<number | null>({
  create: () => null,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(setPeek)) return effect.value;
    if (value !== null && tr.docChanged) return tr.changes.mapPos(value);
    return value;
  },
});

/** The change the peek shows, found again in the current diff; null when it is gone (staged, reverted, undone). */
function peekedChange(state: EditorState): { change: LineChange; index: number; diff: Diff } | null {
  const at = state.field(peekField, false);
  const diff = state.field(diffField, false);
  if (at === null || at === undefined || !diff) return null;
  const line = state.doc.lineAt(Math.min(at, state.doc.length)).number;
  const index = changeAtLine(diff.changes, line, state.doc);
  const change = diff.changes[index];
  return change ? { change, index, diff } : null;
}

const SVG = 'http://www.w3.org/2000/svg';
/**
 * A `@getnothing/icons` icon drawn by hand, in AVA's style (bold, `ICON_DEFAULTS`): widgets are plain DOM. Its paths
 * are Phosphor's, on a 256 grid.
 */
export function icon(paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
export const ICONS = {
  up: [
    'M216.49,168.49a12,12,0,0,1-17,0L128,97,56.49,168.49a12,12,0,0,1-17-17l80-80a12,12,0,0,1,17,0l80,80A12,12,0,0,1,216.49,168.49Z',
  ],
  down: ['M216.49,104.49l-80,80a12,12,0,0,1-17,0l-80-80a12,12,0,0,1,17-17L128,159l71.51-71.52a12,12,0,0,1,17,17Z'],
  close: [
    'M208.49,191.51a12,12,0,0,1-17,17L128,145,64.49,208.49a12,12,0,0,1-17-17L111,128,47.51,64.49a12,12,0,0,1,17-17L128,111l63.51-63.52a12,12,0,0,1,17,17L145,128Z',
  ],
  plus: [
    'M228,128a12,12,0,0,1-12,12H140v76a12,12,0,0,1-24,0V140H40a12,12,0,0,1,0-24h76V40a12,12,0,0,1,24,0v76h76A12,12,0,0,1,228,128Z',
  ],
  undo: [
    'M236,144a68.07,68.07,0,0,1-68,68H80a12,12,0,0,1,0-24h88a44,44,0,0,0,0-88H61l27.52,27.51a12,12,0,0,1-17,17l-48-48a12,12,0,0,1,0-17l48-48a12,12,0,1,1,17,17L61,76H168A68.08,68.08,0,0,1,236,144Z',
  ],
};

const KIND_LABELS: Record<ChangeKind, string> = { added: 'Added', modified: 'Modified', deleted: 'Deleted' };

class PeekWidget extends WidgetType {
  constructor(
    readonly change: LineChange,
    readonly index: number,
    readonly count: number,
    readonly removed: string[],
    readonly added: string[],
    readonly actions: () => GitActions,
  ) {
    super();
  }
  override eq(other: PeekWidget) {
    return (
      other.index === this.index &&
      other.count === this.count &&
      other.removed.join('\n') === this.removed.join('\n') &&
      other.added.join('\n') === this.added.join('\n')
    );
  }
  override toDOM(view: EditorView) {
    const box = document.createElement('div');
    box.className = 'cm-git-peek';
    // As wide as the editor shows, whatever the longest line: it stays in view when the code scrolls sideways.
    const gutters = view.dom.querySelector<HTMLElement>('.cm-gutters');
    const left = gutters?.offsetWidth ?? 0;
    box.style.left = `${left}px`;
    box.style.width = `${Math.max(240, view.scrollDOM.clientWidth - left - 12)}px`;
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Change');
    const bar = document.createElement('div');
    bar.className = 'cm-git-peek-bar';
    const title = document.createElement('span');
    title.className = 'cm-git-peek-title';
    const kind = document.createElement('span');
    kind.className = 'cm-git-peek-kind';
    kind.textContent = KIND_LABELS[kindOf(this.change)];
    title.append(kind, ` · change ${this.index + 1} of ${this.count}`);
    const button = (label: string, paths: string[], run: (b: HTMLButtonElement) => void, text = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = label;
      b.setAttribute('aria-label', label);
      b.append(icon(paths));
      if (text) b.append(label);
      else b.className = 'cm-git-peek-icon';
      b.addEventListener('mousedown', (event) => {
        event.preventDefault();
        run(b);
      });
      return b;
    };
    const stage = this.actions().stage;
    bar.append(title);
    if (stage) {
      bar.append(
        button(
          'Stage',
          ICONS.plus,
          (b) => {
            b.disabled = true;
            void stage(this.change, view.state.doc.toString()).finally(() => {
              b.disabled = false;
            });
          },
          true,
        ),
      );
    }
    bar.append(
      button('Revert', ICONS.undo, () => revertChange(view), true),
      button('Previous change (⇧⌥F5)', ICONS.up, () => goToChange(view, -1)),
      button('Next change (⌥F5)', ICONS.down, () => goToChange(view, 1)),
      button('Close (Escape)', ICONS.close, () => view.dispatch({ effects: setPeek.of(null) })),
    );
    const diff = document.createElement('div');
    diff.className = 'cm-git-peek-diff';
    const row = (cls: string, sign: string, text: string) => {
      const line = document.createElement('div');
      line.className = cls;
      const mark = document.createElement('span');
      mark.className = 'cm-git-peek-sign';
      mark.textContent = sign;
      line.append(mark, text);
      diff.append(line);
    };
    for (const text of this.removed) row('cm-git-peek-removed', '−', text);
    for (const text of this.added) row('cm-git-peek-added', '+', text);
    box.append(bar, diff);
    return box;
  }
  override ignoreEvent() {
    return true;
  }
}

/** The peek's widget, under the change's last line (or under the line its deleted lines were below). */
function peekDecorations(state: EditorState, actions: () => GitActions): DecorationSet {
  const found = peekedChange(state);
  if (!found) return Decoration.none;
  const { change, index, diff } = found;
  const doc = state.doc;
  const added: string[] = [];
  for (let n = change.newFrom + 1; n <= Math.min(change.newTo, doc.lines); n++) added.push(doc.line(n).text);
  if (change.newTo === doc.lines && added.length > 0 && added[added.length - 1] === '' && change.newTo > 0) {
    added.pop();
  }
  const widget = new PeekWidget(change, index, diff.changes.length, oldLines(diff.base, change), added, actions);
  const lastLine = change.newTo > change.newFrom ? change.newTo : change.newFrom;
  const at = lastLine === 0 ? 0 : doc.line(Math.min(lastLine, doc.lines)).to;
  return Decoration.set([Decoration.widget({ widget, block: true, side: lastLine === 0 ? -1 : 1 }).range(at)]);
}

/** Opens the peek on the change at a line (from 1), or closes it when it already shows that one. */
function togglePeek(view: EditorView, line: number) {
  const diff = view.state.field(diffField, false);
  if (!diff) return;
  const index = changeAtLine(diff.changes, line, view.state.doc);
  const change = diff.changes[index];
  if (!change) return;
  const current = peekedChange(view.state);
  const from = startOf(view.state.doc, change);
  view.dispatch({ effects: setPeek.of(current?.index === index ? null : from) });
}

/** Puts the staged text back for the change the peek shows: one undoable edit. */
function revertChange(view: EditorView) {
  const found = peekedChange(view.state);
  if (!found) return;
  const { change, diff } = found;
  const doc = view.state.doc;
  const base = diff.base;
  const posIn = (text: Text, line: number) => (line < text.lines ? text.line(line + 1).from : text.length);
  view.dispatch({
    changes: {
      from: posIn(doc, change.newFrom),
      to: posIn(doc, change.newTo),
      insert: base.sliceString(posIn(base, change.oldFrom), posIn(base, change.oldTo)),
    },
    effects: setPeek.of(null),
    userEvent: 'input.revert',
  });
  view.focus();
}

/**
 * Moves the cursor to the next (1) or previous (-1) change against the staged text, round the file, and the peek
 * with it when it is open (⌥F5, ⇧⌥F5). False when the file has no changes (or no gutter).
 */
export function goToChange(view: EditorView, step: 1 | -1): boolean {
  const diff = view.state.field(diffField, false);
  if (!diff || diff.changes.length === 0) return false;
  const doc = view.state.doc;
  const line = doc.lineAt(view.state.selection.main.head).number - 1;
  const starts = diff.changes.map((c) => Math.min(c.newFrom, doc.lines - 1));
  const peeked = peekedChange(view.state);
  const count = diff.changes.length;
  // From the change the peek shows, when it is open; else from the cursor.
  let index: number;
  if (peeked) index = (peeked.index + step + count) % count;
  else if (step === 1) {
    index = Math.max(
      0,
      starts.findIndex((s) => s > line),
    );
  } else {
    index = starts.length - 1;
    for (let i = starts.length - 1; i >= 0; i--) {
      if ((starts[i] ?? 0) < line) {
        index = i;
        break;
      }
    }
  }
  const change = diff.changes[index];
  if (!change) return false;
  const from = startOf(doc, change);
  const open = view.state.field(peekField, false) !== null;
  view.dispatch({
    selection: EditorSelection.cursor(from),
    effects: [EditorView.scrollIntoView(from, { y: 'center' }), ...(open ? [setPeek.of(from)] : [])],
  });
  view.focus();
  return true;
}

/**
 * Change bars in the gutter, as VS Code's: green for added lines, blue for changed ones, a red mark where lines went.
 * Compared with the staged text. A click opens a peek under the change: its old and new lines, Stage, Revert, and the
 * next and previous changes.
 */
export function gitGutter(base: string, actions: () => GitActions): Extension {
  const baseText = textOf(base);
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
          const doc = this.view.state.doc;
          const changes = lineChanges(baseText, doc);
          this.view.dispatch({
            effects: [setDiff.of({ base: baseText, changes }), setMarkers.of(markersOf(changes, doc))],
          });
        }, delay);
      }
      destroy() {
        clearTimeout(this.timer);
      }
    },
  );
  const peek = StateField.define<DecorationSet>({
    create: (state) => peekDecorations(state, actions),
    update: (value, tr) =>
      tr.docChanged || tr.effects.some((e) => e.is(setPeek) || e.is(setDiff))
        ? peekDecorations(tr.state, actions)
        : value,
    provide: (field) => EditorView.decorations.from(field),
  });
  return [
    gutterTheme,
    diffField,
    markerField,
    peekField,
    peek,
    refresh,
    EditorView.domEventHandlers({
      keydown: (event, view) => {
        if (event.key !== 'Escape' || view.state.field(peekField, false) === null) return false;
        view.dispatch({ effects: setPeek.of(null) });
        return true;
      },
    }),
    gutter({
      class: 'cm-git-gutter',
      markers: (view) => view.state.field(markerField),
      domEventHandlers: {
        mousedown: (view, line) => {
          const number = view.state.doc.lineAt(line.from).number;
          const diff = view.state.field(diffField, false);
          if (!diff || changeAtLine(diff.changes, number, view.state.doc) < 0) return false;
          togglePeek(view, number);
          return true;
        },
      },
    }),
  ];
}

export type BlameLine = ScmBlame;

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

export function ago(seconds: number): string {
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

/** Blame on demand: a card at the cursor's line with the commit that last changed it, until the cursor moves. */
type BlameCard = { pos: number; blame: BlameLine | null; openCommit: ((blame: BlameLine) => void) | null };
const setBlameCard = StateEffect.define<BlameCard | null>();
const blameCardField = StateField.define<BlameCard | null>({
  create: () => null,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(setBlameCard)) return effect.value;
    return tr.docChanged || tr.selection ? null : value;
  },
  provide: (field) =>
    showTooltip.from(field, (card): Tooltip | null =>
      card
        ? {
            pos: card.pos,
            above: true,
            create: () => ({ dom: blameCardDom(card) }),
          }
        : null,
    ),
});

function blameCardDom(card: BlameCard): HTMLElement {
  const box = document.createElement('div');
  box.className = 'cm-git-blame-card';
  const blame = card.blame;
  if (!blame) {
    box.textContent = 'Not committed yet: this line changed since the last commit.';
    return box;
  }
  const head = document.createElement('div');
  head.className = 'cm-git-blame-head';
  const author = document.createElement('span');
  author.className = 'cm-git-blame-author';
  author.textContent = blame.author;
  const when = document.createElement('span');
  when.textContent = `${ago(blame.time)} · ${new Date(blame.time * 1000).toLocaleDateString()}`;
  const hash = document.createElement('span');
  hash.className = 'cm-git-blame-hash';
  hash.textContent = blame.hash.slice(0, 7);
  head.append(author, when, hash);
  const summary = document.createElement('div');
  summary.className = 'cm-git-blame-summary';
  summary.textContent = blame.summary;
  box.append(head, summary);
  const open = card.openCommit;
  if (open) {
    const actions = document.createElement('div');
    actions.className = 'cm-git-blame-actions';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Show the commit’s changes';
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      open(blame);
    });
    actions.append(button);
    box.append(actions);
  }
  return box;
}

/** The blame card's state: in every file editor, so a command can show it. */
export const blameCard: Extension = [gutterTheme, blameCardField];

/** Shows who last changed the cursor's line (already read), in a card above it. */
export function showBlameCard(
  view: EditorView,
  blame: BlameLine | null,
  openCommit: ((blame: BlameLine) => void) | null,
) {
  if (view.state.field(blameCardField, false) === undefined) return;
  const pos = view.state.selection.main.head;
  view.dispatch({ effects: setBlameCard.of({ pos, blame, openCommit }) });
}
