import { type Extension, RangeSet, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  ViewPlugin,
  WidgetType,
  gutter,
  hoverTooltip,
} from '@codemirror/view';

import type { Breakpoint } from './api';
import {
  breakpointsOf,
  debugState,
  evaluate,
  loadBreakpoints,
  loadChildren,
  putBreakpoint,
  removeBreakpoint,
  setFileBreakpoints,
  subscribeDebug,
  toggleBreakpoint,
  verifiedOf,
} from './debug';
import { exceptionLine } from './debugExceptionWidget';
import { describe, expressionAt } from './debugText';
import { editorPath } from './editorCommands';
import { focusedEditor } from './symbols';

/**
 * The debugger in the editor: breakpoints in a gutter left of the line numbers (a click sets or removes one, a right
 * click edits its condition, hit count or log message inline), the line the program stopped at, and the value of
 * what the pointer rests on while it is stopped.
 */
type Mark = { breakpoint: Breakpoint | null; current: boolean; unverified: boolean };

function kindOf(b: Breakpoint): 'log' | 'conditional' | 'plain' {
  if (b.logMessage) return 'log';
  if (b.condition || b.hitCondition) return 'conditional';
  return 'plain';
}

const EDIT_KINDS = ['condition', 'hitCondition', 'logMessage'] as const;
const asKind = (value: string): EditKind => EDIT_KINDS.find((k) => k === value) ?? 'condition';

class BreakpointMarker extends GutterMarker {
  constructor(readonly mark: Mark) {
    super();
  }
  override eq(other: GutterMarker) {
    return (
      other instanceof BreakpointMarker &&
      other.mark.current === this.mark.current &&
      other.mark.unverified === this.mark.unverified &&
      JSON.stringify(other.mark.breakpoint) === JSON.stringify(this.mark.breakpoint)
    );
  }
  override toDOM() {
    const span = document.createElement('span');
    const b = this.mark.breakpoint;
    const kind = b ? kindOf(b) : '';
    span.className = [
      'cm-bp',
      b ? `cm-bp-${kind}` : '',
      b && !b.enabled ? 'cm-bp-disabled' : '',
      this.mark.unverified ? 'cm-bp-unverified' : '',
      this.mark.current ? 'cm-bp-current' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const what = b ? describe(b) : '';
    span.title = [what, b && !b.enabled ? '(disabled)' : '', this.mark.unverified ? '(not bound yet)' : '']
      .filter(Boolean)
      .join(' ');
    return span;
  }
}

class EmptyMarker extends GutterMarker {
  override toDOM() {
    return document.createElement('span');
  }
}
const EMPTY = new EmptyMarker();

const setMarks = StateEffect.define<RangeSet<GutterMarker>>();

const marks = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setMarks)) return effect.value;
    return value.map(tr.changes);
  },
});

const setCurrent = StateEffect.define<number | null>();
const currentLine = Decoration.line({ class: 'cm-debug-current' });

const current = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(setCurrent)) continue;
      const line = effect.value;
      if (line === null || line < 1 || line > tr.state.doc.lines) return Decoration.none;
      return Decoration.set([currentLine.range(tr.state.doc.line(line).from)]);
    }
    return value.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

// ---- Editing a breakpoint inline ----------------------------------------------------------------------------------

type EditKind = 'condition' | 'hitCondition' | 'logMessage';
const openEditor = StateEffect.define<{ line: number; kind: EditKind } | null>();

class BreakpointEditor extends WidgetType {
  constructor(
    readonly projectId: string,
    readonly path: string,
    readonly line: number,
    readonly kind: EditKind,
  ) {
    super();
  }
  override eq(other: WidgetType) {
    return other instanceof BreakpointEditor && other.line === this.line && other.kind === this.kind;
  }
  override ignoreEvent() {
    return true;
  }
  override toDOM(view: EditorView) {
    const existing = breakpointsOf(this.projectId).find((b) => b.path === this.path && b.line === this.line);
    const wrap = document.createElement('div');
    wrap.className = 'cm-bp-editor';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'What the breakpoint uses');
    for (const [value, label] of [
      ['condition', 'Expression'],
      ['hitCondition', 'Hit count'],
      ['logMessage', 'Log message'],
    ] as const) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      select.append(option);
    }
    select.value = this.kind;
    const input = document.createElement('input');
    input.type = 'text';
    input.spellcheck = false;
    const placeholders: Record<EditKind, string> = {
      condition: 'Stop when this expression is true. Enter to save, Escape to cancel.',
      hitCondition: 'Stop when the hit count matches (5, > 3, % 2). Enter to save.',
      logMessage: 'Write this and go on; {expression} is filled. Enter to save.',
    };
    const fill = () => {
      const kind = asKind(select.value);
      input.placeholder = placeholders[kind];
      input.value = existing?.[kind] ?? '';
      input.setAttribute('aria-label', placeholders[kind]);
    };
    fill();
    const close = () => {
      view.dispatch({ effects: openEditor.of(null) });
      view.focus();
    };
    select.addEventListener('change', () => {
      fill();
      input.focus();
    });
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const kind = asKind(select.value);
        putBreakpoint(this.projectId, {
          path: this.path,
          line: this.line,
          condition: existing?.condition ?? null,
          hitCondition: existing?.hitCondition ?? null,
          logMessage: existing?.logMessage ?? null,
          enabled: true,
          [kind]: input.value.trim() || null,
        });
        close();
      }
    });
    wrap.append(select, input);
    if (existing) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        removeBreakpoint(this.projectId, this.path, this.line);
        close();
      });
      wrap.append(remove);
    }
    requestAnimationFrame(() => input.focus());
    return wrap;
  }
}

function editorField(projectId: string, path: string) {
  return StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      for (const effect of tr.effects) {
        if (!effect.is(openEditor)) continue;
        const target = effect.value;
        if (!target || target.line > tr.state.doc.lines) return Decoration.none;
        const line = tr.state.doc.line(target.line);
        return Decoration.set([
          Decoration.widget({
            widget: new BreakpointEditor(projectId, path, target.line, target.kind),
            block: true,
            side: 1,
          }).range(line.to),
        ]);
      }
      return value.map(tr.changes);
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}

// ---- Hover --------------------------------------------------------------------------------------------------------

const KEYWORDS = new Set([
  'const',
  'let',
  'var',
  'function',
  'return',
  'if',
  'else',
  'await',
  'async',
  'new',
  'import',
  'export',
  'from',
  'fn',
  'pub',
  'mut',
  'def',
  'class',
  'true',
  'false',
  'null',
  'undefined',
  'None',
  'self',
]);

function debugHover(projectId: string) {
  return hoverTooltip(
    async (view, pos) => {
      const s = debugState();
      if (s.status !== 'stopped' || s.projectId !== projectId || !s.focus) return null;
      const line = view.state.doc.lineAt(pos);
      const found = expressionAt(line.text, pos - line.from);
      if (!found || KEYWORDS.has(found.expression)) return null;
      let result;
      try {
        result = await evaluate(found.expression, 'hover');
      } catch {
        return null;
      }
      const children = result.ref > 0 ? await loadChildren(result.ref) : [];
      return {
        pos: line.from + found.from,
        end: line.from + found.to,
        above: true,
        create: () => {
          const dom = document.createElement('div');
          dom.className = 'cm-debug-hover';
          const head = document.createElement('div');
          head.className = 'cm-debug-hover-head';
          head.textContent = `${found.expression}: ${result.value}`;
          dom.append(head);
          for (const child of children.slice(0, 40)) {
            const row = document.createElement('div');
            row.className = 'cm-debug-hover-row';
            const name = document.createElement('span');
            name.className = 'cm-debug-hover-name';
            name.textContent = `${child.name}: `;
            const value = document.createElement('span');
            value.textContent = child.value;
            row.append(name, value);
            dom.append(row);
          }
          return { dom };
        },
      };
    },
    { hoverTime: 350 },
  );
}

// ---- Theme --------------------------------------------------------------------------------------------------------

const theme = EditorView.baseTheme({
  '.cm-bp-gutter': { width: '16px', cursor: 'pointer' },
  '.cm-bp-gutter .cm-gutterElement': { position: 'relative' },
  // A faint dot where a click would set one, as VS Code.
  '.cm-bp-gutter .cm-gutterElement:hover::before': {
    content: '""',
    position: 'absolute',
    left: '4px',
    top: 'calc(50% - 4px)',
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    background: 'color-mix(in srgb, var(--color-danger) 40%, transparent)',
  },
  '.cm-bp': { position: 'absolute', left: '3px', top: 'calc(50% - 5px)', width: '10px', height: '10px', zIndex: '1' },
  '.cm-bp-plain, .cm-bp-conditional, .cm-bp-log': { background: 'var(--color-danger)', borderRadius: '50%' },
  '.cm-bp-conditional::after': {
    content: '""',
    position: 'absolute',
    left: '2px',
    right: '2px',
    top: '4px',
    height: '2px',
    background: 'var(--color-panel)',
  },
  '.cm-bp-log': { borderRadius: '1px', transform: 'rotate(45deg) scale(0.85)' },
  '.cm-bp-disabled': { background: 'var(--color-faint)' },
  '.cm-bp-unverified': {
    background: 'transparent',
    boxShadow: 'inset 0 0 0 1.5px var(--color-danger)',
  },
  '.cm-bp-disabled.cm-bp-unverified': { boxShadow: 'inset 0 0 0 1.5px var(--color-faint)' },
  // The line the program stopped at: an amber arrow over the breakpoint, if any.
  '.cm-bp-current::before': {
    content: '""',
    position: 'absolute',
    left: '-1px',
    top: '-1px',
    borderLeft: '9px solid var(--color-warning)',
    borderTop: '6px solid transparent',
    borderBottom: '6px solid transparent',
    transform: 'none',
  },
  '.cm-bp-log.cm-bp-current::before': { transform: 'rotate(-45deg)' },
  '.cm-line.cm-debug-current, .cm-line.cm-activeLine.cm-debug-current': {
    backgroundColor: 'color-mix(in srgb, var(--color-warning) 18%, transparent)',
  },
  '.cm-bp-editor': {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    margin: '2px 0 2px 4px',
    padding: '4px 6px',
    borderRadius: '8px',
    background: 'var(--color-plate-2, var(--color-panel))',
    boxShadow: 'inset 0 0 0 1px var(--color-border-strong)',
    fontFamily: 'var(--font-sans, inherit)',
    fontSize: '12px',
  },
  '.cm-bp-editor select, .cm-bp-editor input, .cm-bp-editor button': {
    font: 'inherit',
    color: 'var(--color-foreground)',
    background: 'transparent',
    border: 'none',
    outline: 'none',
  },
  '.cm-bp-editor input': { flex: '1', minWidth: '0', fontFamily: 'var(--font-mono, monospace)' },
  '.cm-bp-editor button': { color: 'var(--color-muted)', cursor: 'pointer' },
  '.cm-bp-editor button:hover': { color: 'var(--color-danger)' },
  '.cm-debug-hover': {
    maxWidth: '520px',
    maxHeight: '320px',
    overflow: 'auto',
    padding: '6px 8px',
    fontFamily: 'var(--font-mono, monospace)',
    fontSize: '12px',
  },
  '.cm-debug-hover-head': { fontWeight: '600', whiteSpace: 'pre-wrap', wordBreak: 'break-all' },
  '.cm-debug-hover-row': { paddingLeft: '10px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  '.cm-debug-hover-name': { color: 'var(--ava-syntax-attribute, var(--color-accent-text))' },
});

// ---- Putting it together ------------------------------------------------------------------------------------------

/** The debugger's parts of a project file's editor. */
export function debugEditor(projectId: string, path: string): Extension {
  void loadBreakpoints(projectId);
  const editing = editorField(projectId, path);
  /** The marks for the store's breakpoints of this file and where the program stands. */
  const build = (view: EditorView) => {
    const s = debugState();
    const doc = view.state.doc;
    const lines = new Map<number, Mark>();
    const live = Object.keys(s.sessions).length > 0;
    for (const b of breakpointsOf(projectId)) {
      if (b.path !== path || b.line > doc.lines) continue;
      const verified = verifiedOf(path, b.line);
      lines.set(b.line, {
        breakpoint: b,
        current: false,
        unverified: live && b.enabled && verified?.verified === false,
      });
    }
    const here = s.projectId === projectId && s.location?.path === path ? s.location.line : null;
    if (here !== null && here <= doc.lines) {
      const mark = lines.get(here);
      lines.set(here, mark ? { ...mark, current: true } : { breakpoint: null, current: true, unverified: false });
    }
    const ranges = [...lines.entries()]
      .sort(([a], [b]) => a - b)
      .map(([line, mark]) => new BreakpointMarker(mark).range(doc.line(line).from));
    view.dispatch({ effects: [setMarks.of(RangeSet.of(ranges)), setCurrent.of(here)] });
  };
  let saveTimer = 0;
  const plugin = ViewPlugin.define((view) => {
    let last: unknown[] = [];
    const unsubscribe = subscribeDebug(() => {
      const s = debugState();
      const now = [s.breakpoints[projectId], s.verified, s.location, s.sessions];
      if (now.every((v, i) => v === last[i])) return;
      last = now;
      queueMicrotask(() => {
        if (view.dom.isConnected) build(view);
      });
    });
    queueMicrotask(() => {
      if (view.dom.isConnected) build(view);
    });
    return {
      update(update) {
        if (!update.docChanged) return;
        // Lines added or removed above a breakpoint move it: saved once the typing stops.
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => {
          if (!view.dom.isConnected) return;
          const moved: Breakpoint[] = [];
          const cursor = view.state.field(marks).iter();
          for (; cursor.value; cursor.next()) {
            const marker = cursor.value;
            if (!(marker instanceof BreakpointMarker) || !marker.mark.breakpoint) continue;
            moved.push({ ...marker.mark.breakpoint, line: view.state.doc.lineAt(cursor.from).number });
          }
          const before = breakpointsOf(projectId).filter((b) => b.path === path);
          const same = before.length === moved.length && before.every((b) => moved.some((m) => m.line === b.line));
          if (!same) void setFileBreakpoints(projectId, path, moved);
        }, 600);
      },
      destroy() {
        unsubscribe();
        window.clearTimeout(saveTimer);
      },
    };
  });
  const lineAt = (view: EditorView, from: number) => view.state.doc.lineAt(from).number;
  return [
    marks,
    current,
    editing,
    plugin,
    theme,
    debugHover(projectId),
    exceptionLine(projectId, path),
    gutter({
      class: 'cm-bp-gutter',
      markers: (view) => view.state.field(marks),
      // An empty mark on the other lines: each has an element, so hovering it shows where a click would set one.
      lineMarker: (_view, _line, others) => (others.length ? null : EMPTY),
      initialSpacer: () => new BreakpointMarker({ breakpoint: null, current: false, unverified: false }),
      domEventHandlers: {
        mousedown(view, block, event) {
          if (!(event instanceof MouseEvent) || event.button !== 0 || event.ctrlKey) return false;
          toggleBreakpoint(projectId, path, lineAt(view, block.from));
          return true;
        },
        contextmenu(view, block, event) {
          event.preventDefault();
          const line = lineAt(view, block.from);
          const existing = breakpointsOf(projectId).find((b) => b.path === path && b.line === line);
          let kind: EditKind = 'condition';
          if (existing?.logMessage) kind = 'logMessage';
          else if (existing?.hitCondition) kind = 'hitCondition';
          view.dispatch({ effects: openEditor.of({ line, kind }) });
          return true;
        },
      },
    }),
  ];
}

/** F9: a breakpoint on the cursor's line of the focused editor, or none. */
export function toggleBreakpointAtCursor(projectId: string): boolean {
  const view = focusedEditor();
  const path = view ? editorPath(view) : null;
  if (!view || !path) return false;
  toggleBreakpoint(projectId, path, view.state.doc.lineAt(view.state.selection.main.head).number);
  return true;
}

/** The inline editor of the cursor line's breakpoint (its condition), in the focused editor. */
export function editBreakpointAtCursor(kind: EditKind = 'condition'): boolean {
  const view = focusedEditor();
  if (!view) return false;
  const line = view.state.doc.lineAt(view.state.selection.main.head).number;
  view.dispatch({ effects: openEditor.of({ line, kind }) });
  return true;
}
