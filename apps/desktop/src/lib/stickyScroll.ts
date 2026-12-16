import { foldNodeProp, highlightingFor, language, StreamLanguage, syntaxTree } from '@codemirror/language';
import type { EditorState, Extension, Text } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { highlightTree } from '@lezer/highlight';

/** A scope around a place: the line that opens it (from 1), and where it ends. */
export type Scope = { line: number; end: number };

/** VS Code's `editor.stickyScroll.maxLineCount`. */
const MAX_LINES = 5;

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>;
type Fold = (node: SyntaxNode, state: EditorState) => { from: number; to: number } | null;

/** What folds is a scope (a body, an object, a JSX element), but text that folds is not. */
const NOT_SCOPES = /Comment|String|Template/;
/** An earlier body of the same statement: an `else` or a `catch` is headed by its own line, not by the `if`. */
const BODY = /(Block|Body|Clause)$/;
const DECORATION = /Decorator|Annotation|Attribute(Item)?$|Comment/;

/**
 * Where the line heading a scope is: the start of the statement the body ends (`function f(` when the parameters take
 * several lines), past its decorators.
 */
function headerOf(node: SyntaxNode): number {
  let at = node;
  for (let parent = at.parent; parent; parent = at.parent) {
    if (parent.to !== at.to || parent.type.isTop || parent.type.prop(foldNodeProp)) break;
    let earlier = at.prevSibling;
    while (earlier && !BODY.test(earlier.name)) earlier = earlier.prevSibling;
    if (earlier) break;
    at = parent;
  }
  if (at === node) return node.from;
  let first = at.firstChild;
  while (first?.nextSibling && DECORATION.test(first.name)) first = first.nextSibling;
  return first?.from ?? at.from;
}

/** The scopes around a position in the syntax tree, the outermost first, one per line. */
function treeScopes(state: EditorState, pos: number, side: 1 | -1): Scope[] {
  const scopes: Scope[] = [];
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); node; node = node.parent) {
    const fold: Fold | undefined = NOT_SCOPES.test(node.name) ? undefined : node.type.prop(foldNodeProp);
    const range = fold?.(node, state);
    if (!range) continue;
    const line = state.doc.lineAt(headerOf(node)).number;
    if (state.doc.lineAt(range.to).number === line) continue;
    if (scopes[0]?.line === line) scopes[0] = { line, end: range.to };
    else scopes.unshift({ line, end: range.to });
  }
  return scopes;
}

/** How far the indentation is read, up for what opens a scope and down for its end (only a near one is seen). */
const LOOK_UP = 2000;
const LOOK_DOWN = 12;
const CLOSER = /^(?:[\])}]|end\b|fi\b|done\b|esac\b)/;

const indentOf = (text: string) => text.length - text.trimStart().length;

/** The scopes around a line by indentation alone, for languages without a syntax tree to read. */
export function indentScopes(doc: Text, line: number, own = false): Scope[] {
  let from = line;
  while (from < doc.lines && from < line + LOOK_DOWN && !doc.line(from).text.trim()) from += 1;
  let indent = indentOf(doc.line(from).text);
  const found: { line: number; indent: number }[] = [];
  if (own && from === line) {
    let next = line + 1;
    while (next < doc.lines && next < line + LOOK_DOWN && !doc.line(next).text.trim()) next += 1;
    if (next <= doc.lines && indentOf(doc.line(next).text) > indent) found.push({ line, indent });
  }
  for (let n = from - 1; n >= 1 && n > from - LOOK_UP && indent > 0; n -= 1) {
    const text = doc.line(n).text;
    const trimmed = text.trim();
    // A brace on its own line, or the end of the parameters (`) {`, `}: {`), does not name the scope: a line above does.
    if (!trimmed || /^(?:[[\](){};,]+$|\)|\}\s*[:)])/.test(trimmed) || indentOf(text) >= indent) continue;
    indent = indentOf(text);
    found.unshift({ line: n, indent });
  }
  return found.map((scope) => {
    let last = doc.line(from).to;
    for (let n = from + 1; n <= doc.lines; n += 1) {
      if (n > from + LOOK_DOWN) return { line: scope.line, end: doc.length };
      const { text, to } = doc.line(n);
      if (!text.trim()) continue;
      if (indentOf(text) <= scope.indent) {
        if (CLOSER.test(text.trimStart())) last = to;
        break;
      }
      last = to;
    }
    return { line: scope.line, end: last };
  });
}

/**
 * The scopes whose body a line is in, the outermost first. `own` counts the one the line itself opens too: its header
 * is already partly out of view.
 */
export function scopesAt(state: EditorState, number: number, own = false): Scope[] {
  const lang = state.facet(language);
  // Text has no scopes: Markdown's paragraphs fold, but a paragraph's first line heads nothing.
  if (!lang || lang.name === 'markdown') return [];
  const line = state.doc.line(number);
  if (lang instanceof StreamLanguage || syntaxTree(state).length < line.from) {
    return indentScopes(state.doc, number, own);
  }
  const around = treeScopes(state, line.from, 1).filter((s) => s.line < number);
  if (!own) return around;
  const opened = treeScopes(state, line.to, -1).filter((s) => s.line <= number);
  return opened.at(-1)?.line === number ? opened : around;
}

/** What the pinned lines need to know of the editor's layout. */
export type Layout = {
  /** The line shown at a height below the top of the text's view, and whether its top is above that height. */
  lineAt: (offset: number) => { number: number; cut: boolean };
  lineHeight: number;
};

/** The scopes to pin: one more line as long as what shows under the lines already pinned is deeper. */
export function pinnedScopes(state: EditorState, { lineAt, lineHeight }: Layout): Scope[] {
  let pinned: Scope[] = [];
  for (let count = 0; count < MAX_LINES; count += 1) {
    const { number, cut } = lineAt(count * lineHeight);
    const scopes = scopesAt(state, number, cut);
    const last = pinned.at(-1);
    if (scopes.length <= count || (last && scopes[count - 1]?.line !== last.line)) break;
    pinned = scopes.slice(0, count + 1);
  }
  return pinned;
}

const theme = EditorView.baseTheme({
  '.cm-sticky': {
    position: 'absolute',
    left: '0',
    zIndex: '2',
    overflow: 'hidden',
    backgroundColor: 'var(--color-panel)',
    borderBottom: '1px solid var(--color-border-strong)',
    boxShadow: '0 4px 8px -4px rgb(0 0 0 / 0.18)',
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--ava-code-size, 12.5px)',
    fontVariantLigatures: 'var(--ava-code-ligatures, normal)',
    userSelect: 'none',
    cursor: 'pointer',
  },
  '.cm-sticky[hidden]': { display: 'none' },
  '.cm-sticky-line': { position: 'relative', overflow: 'hidden', backgroundColor: 'var(--color-panel)' },
  '.cm-sticky-line:hover': { backgroundImage: 'linear-gradient(var(--color-hover), var(--color-hover))' },
  '.cm-sticky-number': {
    position: 'absolute',
    left: '0',
    boxSizing: 'border-box',
    paddingRight: '3px',
    textAlign: 'right',
    color: 'var(--ava-editor-gutter, var(--color-faint))',
  },
  '.cm-sticky-clip': { position: 'absolute', right: '0', top: '0', bottom: '0', overflow: 'hidden' },
  // As `.cm-line`, so the code stands right above its own column.
  '.cm-sticky-code': { display: 'inline-block', padding: '0 2px 0 6px', whiteSpace: 'pre' },
});

/** A line's code with the syntax colours it has in the editor. */
function paint(state: EditorState, from: number, to: number, into: HTMLElement) {
  let at = from;
  const add = (end: number, classes: string) => {
    if (end <= at) return;
    const text = state.sliceDoc(at, end);
    if (classes) {
      const span = document.createElement('span');
      span.className = classes;
      span.textContent = text;
      into.append(span);
    } else into.append(text);
    at = end;
  };
  highlightTree(
    syntaxTree(state),
    { style: (tags) => highlightingFor(state, tags) },
    (start, end, classes) => {
      add(Math.min(start, to), '');
      add(Math.min(end, to), classes);
    },
    from,
    to,
  );
  add(to, '');
}

type Measured = {
  scopes: Scope[];
  /** How far the last line is pushed up by the end of its scope. */
  push: number;
  top: number;
  right: number;
  lineHeight: number;
  /** Where the line numbers end, 0 without them, and where the code starts. */
  numbers: number;
  gutters: number;
  scrollLeft: number;
  tabSize: string;
};

const plugin = ViewPlugin.fromClass(
  class {
    readonly dom = document.createElement('div');
    height = 0;
    private lines: number[] = [];
    private drawn: unknown[] = [];
    private lineHeight = 0;
    private readonly measure = {
      key: this,
      read: (view: EditorView) => this.read(view),
      write: (measured: Measured, view: EditorView) => this.write(measured, view),
    };

    constructor(readonly view: EditorView) {
      this.dom.className = 'cm-sticky';
      this.dom.hidden = true;
      // The same lines are in the text: a screen reader has them there.
      this.dom.setAttribute('aria-hidden', 'true');
      this.dom.addEventListener('mousedown', (event) => {
        event.preventDefault();
        if (event.button === 0 && event.target instanceof Element) this.jump(event.target);
      });
      // It lies over the scrolled code without being in it.
      this.dom.addEventListener(
        'wheel',
        (event) => view.scrollDOM.scrollBy({ left: event.deltaX, top: event.deltaY, behavior: 'instant' }),
        { passive: true },
      );
      view.dom.append(this.dom);
      this.schedule();
    }

    // Every update: the measure is a few lookups in the tree, and what changes the layout (the minimap showing up, a
    // panel) does not always say so.
    update(_update: ViewUpdate) {
      this.schedule();
    }

    schedule() {
      this.view.requestMeasure(this.measure);
    }

    private read(view: EditorView): Measured {
      const { scrollDOM, state } = view;
      const lineHeight = view.defaultLineHeight;
      const top = scrollDOM.scrollTop - view.documentPadding.top;
      const scopes =
        top <= 0
          ? []
          : pinnedScopes(state, {
              lineHeight,
              lineAt: (offset) => {
                const block = view.lineBlockAtHeight(top + offset);
                // Less than a pixel out of view (the scroll rounded) is not cut.
                return { number: state.doc.lineAt(block.from).number, cut: block.top < top + offset - 1 };
              },
            });
      const last = scopes.at(-1);
      const gutters = scrollDOM.querySelector<HTMLElement>('.cm-gutters-before, .cm-gutters');
      const numbers = gutters?.querySelector<HTMLElement>('.cm-lineNumbers');
      const minimap = scrollDOM.querySelector<HTMLElement>(':scope > .cm-minimap-gutter');
      return {
        scopes,
        push: last ? Math.min(0, view.lineBlockAt(last.end).bottom - top - scopes.length * lineHeight) : 0,
        top: scrollDOM.offsetTop,
        right:
          view.dom.clientWidth - scrollDOM.offsetLeft - scrollDOM.clientWidth + (minimap ? minimap.offsetWidth : 0),
        lineHeight,
        numbers: numbers ? numbers.offsetLeft + numbers.offsetWidth : 0,
        gutters: gutters?.offsetWidth ?? 0,
        scrollLeft: scrollDOM.scrollLeft,
        tabSize: String(state.tabSize),
      };
    }

    private write(m: Measured, view: EditorView) {
      const { dom } = this;
      const count = m.scopes.length;
      this.height = Math.max(0, count * m.lineHeight + m.push);
      this.lineHeight = m.lineHeight;
      dom.hidden = count === 0;
      if (count === 0) return;
      dom.style.top = `${m.top}px`;
      dom.style.right = `${m.right}px`;
      dom.style.height = `${this.height}px`;
      dom.style.tabSize = m.tabSize;
      const lines = m.scopes.map((s) => s.line);
      const drawn = [view.state.doc, syntaxTree(view.state), m.lineHeight, m.numbers, m.gutters, ...lines];
      if (drawn.length !== this.drawn.length || drawn.some((value, i) => value !== this.drawn[i])) {
        this.drawn = drawn;
        this.lines = lines;
        dom.replaceChildren(...lines.map((line, i) => this.row(line, count - i, m)));
      }
      for (const code of dom.querySelectorAll<HTMLElement>('.cm-sticky-code')) {
        code.style.transform = `translateX(${-m.scrollLeft}px)`;
      }
      // The scope ends under its line: the line leaves with it, behind the ones above.
      const lastRow = dom.lastElementChild;
      if (lastRow instanceof HTMLElement) lastRow.style.transform = m.push ? `translateY(${m.push}px)` : '';
    }

    private row(number: number, depth: number, m: Measured): HTMLElement {
      const { state } = this.view;
      const line = state.doc.line(number);
      const row = document.createElement('div');
      row.className = 'cm-sticky-line';
      row.style.height = row.style.lineHeight = `${m.lineHeight}px`;
      row.style.zIndex = String(depth);
      row.title = `Go to line ${number}`;
      if (m.numbers > 0) {
        const label = document.createElement('span');
        label.className = 'cm-sticky-number';
        label.style.width = `${m.numbers}px`;
        label.textContent = String(number);
        row.append(label);
      }
      const clip = document.createElement('div');
      clip.className = 'cm-sticky-clip';
      clip.style.left = `${m.gutters}px`;
      const code = document.createElement('span');
      code.className = 'cm-sticky-code';
      // A minified line is not worth painting past what shows.
      paint(state, line.from, Math.min(line.to, line.from + 1000), code);
      clip.append(code);
      row.append(clip);
      return row;
    }

    /** The cursor at the start of the clicked line, shown right under the lines that stay above it. */
    private jump(target: Element) {
      const index = [...this.dom.children].findIndex((row) => row.contains(target));
      const number = this.lines[index];
      if (!number) return;
      const { view } = this;
      const line = view.state.doc.line(number);
      const anchor = line.from + indentOf(line.text);
      view.dispatch({
        selection: { anchor },
        // The margin kept for the lines pinned now (below), less those that go.
        effects: EditorView.scrollIntoView(anchor, {
          y: 'start',
          yMargin: index * this.lineHeight - this.height,
        }),
        userEvent: 'select',
      });
      view.focus();
    }

    destroy() {
      this.dom.remove();
    }
  },
  {
    eventHandlers: {
      scroll() {
        this.schedule();
      },
    },
    // What is scrolled into view is not left under the pinned lines.
    provide: (self) => EditorView.scrollMargins.of((view) => ({ top: view.plugin(self)?.height ?? 0 })),
  },
);

/**
 * VS Code's sticky scroll: the lines opening the function, class or block at the top of the view stay pinned there, up
 * to five, and a click goes to one. Only the few nodes around the first visible lines are read, at any file size.
 */
export function stickyScroll(): Extension {
  return [theme, plugin];
}
