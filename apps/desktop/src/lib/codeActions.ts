import { forEachDiagnostic } from '@codemirror/lint';
import { LSPPlugin } from '@codemirror/lsp-client';
import { type EditorState, type Extension, Prec, RangeSet, StateEffect, StateField } from '@codemirror/state';
import {
  EditorView,
  gutter,
  GutterMarker,
  keymap,
  showTooltip,
  type Tooltip,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';

import { sampleCodeActions } from './browserBackend';
import { kindLabel, type Range, sortActions, type WorkspaceEdit } from './lspProtocol';
import { notify } from './notify';
import { applyWorkspaceEdit } from './workspaceEdit';

/** A code action as the editor shows it: what it does, and doing it. */
export type Action = {
  title: string;
  /** LSP's kind: `quickfix`, `refactor.extract`, `source.organizeImports`… */
  kind: string;
  /** The server's pick for the problem (VS Code's "preferred" fix). */
  preferred: boolean;
  /** Why it cannot run here, when it cannot. */
  disabled: string | null;
  run: () => Promise<void>;
};

/** A server's code action, or a bare command (older servers). */
type ServerAction = {
  title: string;
  kind?: string;
  isPreferred?: boolean;
  disabled?: { reason: string };
  edit?: WorkspaceEdit;
  command?: ServerCommand | string;
  arguments?: unknown[];
  data?: unknown;
};
type ServerCommand = { title?: string; command: string; arguments?: unknown[] };

/** Where actions come from: the file's language server, or the demo's in the browser. */
type Source = (view: EditorView, from: number, to: number, only?: string[]) => Promise<Action[]>;

const native = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// ---- From the language server -------------------------------------------------------------------------------------

/** The server's diagnostics on the file that touch the range, as it sent them (its code actions need them back). */
let rawDiagnostics: (uri: string) => { range: Range }[] = () => [];
export function setRawDiagnostics(read: (uri: string) => { range: Range }[]) {
  rawDiagnostics = read;
}

function touches(range: Range, start: { line: number; character: number }, end: { line: number; character: number }) {
  const before = (a: typeof start, b: typeof start) =>
    a.line < b.line || (a.line === b.line && a.character < b.character);
  return !before(range.end, start) && !before(end, range.start);
}

function serverAction(plugin: LSPPlugin, item: ServerAction): Action {
  const client = plugin.client;
  const execute = async (command: ServerCommand) => {
    await client.request('workspace/executeCommand', { command: command.command, arguments: command.arguments });
  };
  // A bare Command: its name is the command.
  if (typeof item.command === 'string') {
    const command: ServerCommand = { command: item.command, arguments: item.arguments };
    return { title: item.title, kind: '', preferred: false, disabled: null, run: () => execute(command) };
  }
  const provider = client.serverCapabilities?.codeActionProvider;
  const resolvable =
    typeof provider === 'object' && Boolean((provider as { resolveProvider?: boolean }).resolveProvider);
  return {
    title: item.title,
    kind: item.kind ?? '',
    preferred: item.isPreferred ?? false,
    disabled: item.disabled?.reason ?? null,
    run: async () => {
      let action = item;
      if (!action.edit && resolvable)
        action = await client.request<ServerAction, ServerAction>('codeAction/resolve', item);
      if (action.edit && !(await applyWorkspaceEdit(client, action.edit))) {
        throw new Error('The edit could not be applied.');
      }
      if (action.command && typeof action.command !== 'string') await execute(action.command);
    },
  };
}

const serverSource: Source = async (view, from, to, only) => {
  const plugin = LSPPlugin.get(view);
  if (!plugin || !plugin.client.serverCapabilities?.codeActionProvider) return [];
  plugin.client.sync();
  const start = plugin.toPosition(from);
  const end = plugin.toPosition(to);
  const diagnostics = rawDiagnostics(plugin.uri).filter((d) => touches(d.range, start, end));
  const result = await plugin.client.request<unknown, ServerAction[] | null>('textDocument/codeAction', {
    textDocument: { uri: plugin.uri },
    range: { start, end },
    context: { diagnostics, triggerKind: 1, ...(only ? { only } : {}) },
  });
  return (result ?? []).map((item) => serverAction(plugin, item));
};

// ---- The browser demo ---------------------------------------------------------------------------------------------

/** The demo's fixes (`sampleCodeActions`): each replaces the cursor's line. */
const demoSource: Source = async (view, from, to, only) => {
  const line = view.state.doc.lineAt(from);
  const messages: string[] = [];
  forEachDiagnostic(view.state, (d, dFrom, dTo) => {
    if (dTo >= line.from && dFrom <= view.state.doc.lineAt(to).to) messages.push(d.message);
  });
  return sampleCodeActions(line.text, messages)
    .filter((a) => !only || only.some((kind) => a.kind.startsWith(kind)))
    .map((a) => ({
      title: a.title,
      kind: a.kind,
      preferred: a.preferred,
      disabled: a.disabled,
      run: async () => {
        if (a.replacement === null) return;
        view.dispatch({ changes: { from: line.from, to: line.to, insert: a.replacement }, userEvent: 'input.lsp' });
      },
    }));
};

/** The actions for a range of the view: the server's, the demo's in the browser, none otherwise. */
async function actionsFor(view: EditorView, from: number, to: number, only?: string[]): Promise<Action[]> {
  let source: Source | null = native ? null : demoSource;
  if (LSPPlugin.get(view)) source = serverSource;
  if (!source) return [];
  return sortActions(await source(view, from, to, only));
}

/** Whether the view can have code actions (a language server, or the browser demo). */
export function hasCodeActions(view: EditorView): boolean {
  return Boolean(LSPPlugin.get(view)) || !native;
}

// ---- The lightbulb and the menu ---------------------------------------------------------------------------------

type Menu = { pos: number; actions: Action[]; selected: number };

const setLightbulb = StateEffect.define<{ line: number; fixes: boolean } | null>();
const setMenu = StateEffect.define<Menu | null>();
const moveSelection = StateEffect.define<number>();

/** The line the cursor is on, when it has actions: the lightbulb's line (from 1) and whether a fix is among them. */
const lightbulb = StateField.define<{ line: number; fixes: boolean } | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLightbulb)) return e.value;
    if (value && tr.docChanged) return null;
    return value;
  },
});

const menu = StateField.define<Menu | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    for (const e of tr.effects) {
      if (e.is(setMenu)) next = e.value;
      if (e.is(moveSelection) && next && next.actions.length > 0) {
        const count = next.actions.length;
        next = { ...next, selected: (((next.selected + e.value) % count) + count) % count };
      }
    }
    if (next === value && value && (tr.docChanged || tr.selection)) return null;
    return next;
  },
  provide: (field) => showTooltip.from(field, (open) => (open ? menuTooltip(open) : null)),
});

function menuTooltip(open: Menu): Tooltip {
  return {
    pos: open.pos,
    above: false,
    arrow: false,
    create: (view) => {
      const dom = document.createElement('div');
      dom.className = 'cm-ava-actions';
      const render = (state: EditorState) => {
        const current = state.field(menu);
        dom.replaceChildren();
        if (!current) return;
        if (current.actions.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'cm-ava-actions-empty';
          empty.textContent = 'No code actions here';
          dom.append(empty);
          return;
        }
        const list = document.createElement('ul');
        list.setAttribute('role', 'listbox');
        list.setAttribute('aria-label', 'Code actions');
        current.actions.forEach((action, index) => {
          const item = document.createElement('li');
          item.setAttribute('role', 'option');
          item.setAttribute('aria-selected', String(index === current.selected));
          if (action.disabled) {
            item.setAttribute('aria-disabled', 'true');
            item.title = action.disabled;
          }
          const title = document.createElement('span');
          title.className = 'cm-ava-actions-title';
          title.textContent = action.title;
          const kind = document.createElement('span');
          kind.className = 'cm-ava-actions-kind';
          kind.textContent = action.preferred ? 'Preferred' : kindLabel(action.kind);
          item.append(title, kind);
          item.addEventListener('mousemove', () => {
            const now = view.state.field(menu);
            if (now && now.selected !== index) view.dispatch({ effects: moveSelection.of(index - now.selected) });
          });
          item.addEventListener('mousedown', (event) => {
            event.preventDefault();
            void runAction(view, action);
          });
          list.append(item);
        });
        dom.append(list);
        list.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
      };
      render(view.state);
      return { dom, update: (update) => render(update.state) };
    },
  };
}

async function runAction(view: EditorView, action: Action) {
  view.dispatch({ effects: setMenu.of(null) });
  if (action.disabled) return;
  view.focus();
  try {
    await action.run();
  } catch (error) {
    notify.error(`Couldn’t run “${action.title}”`, error);
  }
}

/** Opens the menu of actions for a range (the cursor's, a problem's). */
export async function openCodeActionsAt(view: EditorView, from: number, to: number) {
  let actions: Action[] = [];
  try {
    actions = await actionsFor(view, from, to);
  } catch (error) {
    notify.error('Couldn’t get the code actions', error);
    return;
  }
  const first = actions.findIndex((a) => !a.disabled);
  view.dispatch({ effects: setMenu.of({ pos: from, actions, selected: Math.max(0, first) }) });
}

/** ⌘.: the actions at the cursor. */
export const openCodeActions = (view: EditorView): boolean => {
  if (!hasCodeActions(view)) return false;
  const { from, to } = view.state.selection.main;
  void openCodeActionsAt(view, from, to);
  return true;
};

/**
 * A whole-file action from the palette: Organize imports (`source.organizeImports`), Fix all (`source.fixAll`).
 * False when the server has none for the file.
 */
export async function runSourceAction(view: EditorView, kind: string): Promise<boolean> {
  const actions = await actionsFor(view, 0, view.state.doc.length, [kind]);
  const action = actions.find((a) => !a.disabled && a.kind.startsWith(kind));
  if (!action) return false;
  await runAction(view, action);
  return true;
}

class Bulb extends GutterMarker {
  constructor(readonly fixes: boolean) {
    super();
  }
  override eq(other: Bulb) {
    return other.fixes === this.fixes;
  }
  override toDOM(view: EditorView) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', `cm-ava-bulb${this.fixes ? ' cm-ava-bulb-fix' : ''}`);
    svg.setAttribute('aria-label', 'Show code actions (⌘.)');
    for (const d of [
      'M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5',
      'M9 18h6',
      'M10 22h4',
    ]) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    const title = document.createElementNS(ns, 'title');
    title.textContent = 'Show code actions (⌘.)';
    svg.append(title);
    svg.addEventListener('mousedown', (event) => {
      event.preventDefault();
      openCodeActions(view);
    });
    return svg;
  }
}

/** Asks for the cursor's actions a moment after it settles; the lightbulb shows when there are some. */
const watcher = ViewPlugin.fromClass(
  class {
    timer: number | null = null;
    asked = 0;
    constructor(readonly view: EditorView) {
      this.schedule();
    }
    update(update: ViewUpdate) {
      if (update.selectionSet || update.docChanged || update.transactions.some((t) => t.effects.length > 0)) {
        if (update.transactions.some((t) => t.effects.some((e) => e.is(setLightbulb) || e.is(setMenu)))) return;
        this.schedule();
      }
    }
    schedule() {
      if (this.timer !== null) window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.ask(), 350);
    }
    async ask() {
      this.timer = null;
      const view = this.view;
      if (!hasCodeActions(view) || !view.hasFocus) return;
      const ticket = ++this.asked;
      const { from, to } = view.state.selection.main;
      const line = view.state.doc.lineAt(from).number;
      const actions = await actionsFor(view, from, to).catch(() => [] as Action[]);
      if (ticket !== this.asked || view.state.doc.lineAt(view.state.selection.main.from).number !== line) return;
      const usable = actions.filter((a) => !a.disabled && !a.kind.startsWith('source'));
      const next = usable.length > 0 ? { line, fixes: usable.some((a) => a.kind.startsWith('quickfix')) } : null;
      const current = view.state.field(lightbulb);
      if (current?.line === next?.line && current?.fixes === next?.fixes) return;
      view.dispatch({ effects: setLightbulb.of(next) });
    }
    destroy() {
      if (this.timer !== null) window.clearTimeout(this.timer);
    }
  },
);

const theme = EditorView.theme({
  '.cm-ava-bulb-gutter': { width: '16px' },
  '.cm-ava-bulb-gutter .cm-gutterElement': { display: 'flex', alignItems: 'center', justifyContent: 'center' },
  '.cm-ava-bulb': {
    width: '14px',
    height: '14px',
    fill: 'none',
    stroke: 'var(--ava-muted)',
    strokeWidth: '2',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    cursor: 'pointer',
  },
  '.cm-ava-bulb-fix': { stroke: 'var(--ava-warning)' },
  '.cm-tooltip.cm-ava-actions-tooltip, .cm-tooltip:has(> .cm-ava-actions)': { padding: '0' },
  '.cm-ava-actions': {
    minWidth: '260px',
    maxWidth: '460px',
    padding: '4px',
    fontFamily: 'var(--font-sans)',
    fontSize: '12.5px',
  },
  '.cm-ava-actions ul': { listStyle: 'none', margin: '0', padding: '0', maxHeight: '280px', overflowY: 'auto' },
  '.cm-ava-actions li': {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    height: '26px',
    padding: '0 8px',
    borderRadius: '6px',
    color: 'var(--ava-fg)',
    cursor: 'default',
  },
  '.cm-ava-actions li[aria-selected=true]': { backgroundColor: 'var(--ava-active)' },
  '.cm-ava-actions li[aria-disabled=true]': { color: 'var(--ava-faint)' },
  '.cm-ava-actions-title': { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  '.cm-ava-actions-kind': { flexShrink: '0', color: 'var(--ava-faint)', fontSize: '11px' },
  // "Quick fix…" in a problem's hover.
  '.cm-diagnosticAction': {
    backgroundColor: 'var(--ava-active)',
    color: 'var(--ava-fg)',
    border: 'none',
    borderRadius: '6px',
    padding: '1px 8px',
    marginLeft: '8px',
    fontFamily: 'var(--font-sans)',
    fontSize: '11.5px',
    cursor: 'pointer',
  },
  '.cm-ava-actions-empty': { padding: '4px 8px', color: 'var(--ava-muted)' },
});

const menuKeys = Prec.highest(
  keymap.of([
    { key: 'ArrowDown', run: (view) => moveIfOpen(view, 1) },
    { key: 'ArrowUp', run: (view) => moveIfOpen(view, -1) },
    { key: 'Ctrl-n', run: (view) => moveIfOpen(view, 1) },
    { key: 'Ctrl-p', run: (view) => moveIfOpen(view, -1) },
    {
      key: 'Enter',
      run: (view) => {
        const open = view.state.field(menu);
        const action = open?.actions[open.selected];
        if (!open) return false;
        if (action) void runAction(view, action);
        else view.dispatch({ effects: setMenu.of(null) });
        return true;
      },
    },
    {
      key: 'Escape',
      run: (view) => {
        if (!view.state.field(menu)) return false;
        view.dispatch({ effects: setMenu.of(null) });
        return true;
      },
    },
  ]),
);

function moveIfOpen(view: EditorView, by: number) {
  if (!view.state.field(menu)) return false;
  view.dispatch({ effects: moveSelection.of(by) });
  return true;
}

/** Code actions in the editor: the lightbulb on the cursor's line, ⌘. for the menu (arrows, Enter, Escape). */
export function codeActions(): Extension {
  return [
    lightbulb,
    menu,
    watcher,
    menuKeys,
    keymap.of([{ key: 'Mod-.', run: openCodeActions, preventDefault: true }]),
    gutter({
      class: 'cm-ava-bulb-gutter',
      markers: (view) => {
        const at = view.state.field(lightbulb);
        if (!at || at.line > view.state.doc.lines) return RangeSet.empty;
        return RangeSet.of([new Bulb(at.fixes).range(view.state.doc.line(at.line).from)]);
      },
      initialSpacer: () => new Bulb(false),
    }),
    theme,
  ];
}
