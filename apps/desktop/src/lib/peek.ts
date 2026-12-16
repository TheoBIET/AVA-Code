import { type LanguageSupport } from '@codemirror/language';
import { LSPPlugin } from '@codemirror/lsp-client';
import {
  Compartment,
  EditorState,
  type Extension,
  Facet,
  Prec,
  StateEffect,
  StateField,
  Text,
} from '@codemirror/state';
import {
  type Command,
  Decoration,
  type DecorationSet,
  EditorView,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  WidgetType,
} from '@codemirror/view';

import { api, errorMessage } from './api';
import { gutterTheme, icon, ICONS } from './gitGutter';
import { openAbsolute } from './lsp';
import { type Location, locationsOf, uriPath } from './lspProtocol';
import { fileView } from './symbols';

/** What a file's editor gives the peek: where it is, and how code looks in it. */
export type PeekSource = {
  projectId: string;
  /** The file, from the project's folder. */
  path: string;
  look: Extension;
  language: (path: string) => Promise<LanguageSupport | null>;
};

type Kind = 'definition' | 'references';

/** What the block shows: the places found, or why there are none. Made once per question, so its widget stays. */
type Peek = {
  kind: Kind;
  places: Location[];
  /** The place shown. */
  index: number;
  message: string | null;
  /** Takes the focus when it first shows, not when it scrolls back into view. */
  focus: boolean;
};

const METHODS = {
  definition: { method: 'textDocument/definition', capability: 'definitionProvider', none: 'No definition found' },
  references: { method: 'textDocument/references', capability: 'referencesProvider', none: 'No references found' },
} as const;

const theme = EditorView.baseTheme({
  '.cm-peek .cm-git-peek-title': { display: 'flex', alignItems: 'baseline', gap: '8px', whiteSpace: 'nowrap' },
  '.cm-peek-name': { fontWeight: '500', color: 'var(--color-foreground)' },
  '.cm-peek-folder': {
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontFamily: 'var(--font-mono)',
    fontSize: '11px',
    color: 'var(--color-faint)',
  },
  '.cm-peek-count': { padding: '0 4px', fontVariantNumeric: 'tabular-nums' },
  '.cm-peek-body': { height: '15em', fontSize: 'var(--ava-code-size, 12.5px)' },
  '.cm-peek-message': { margin: '0', padding: '10px', fontSize: '12px', color: 'var(--color-muted)' },
  '.cm-peek-target': {
    borderRadius: '3px',
    backgroundColor: 'color-mix(in srgb, var(--color-accent) 22%, transparent)',
  },
});

const peekSource = Facet.define<PeekSource, PeekSource | null>({ combine: (all) => all[0] ?? null });
const setPeek = StateEffect.define<{ pos: number; peek: Peek } | null>();

const languageSlot = new Compartment();
/** Lets go of what a block on screen holds: its editor and its observer. */
const cleanups = new WeakMap<HTMLElement, () => void>();

/** An LSP position in a text, held inside it. */
function positionIn(doc: Text, { line, character }: Location['range']['start']): number {
  const at = doc.line(Math.min(line + 1, doc.lines));
  return Math.min(at.from + character, at.to);
}

/** The editor's own path on disk less its path in the project: the project's folder, as the server names it. */
function rootOf(uri: string, path: string): string | null {
  const file = uriPath(uri);
  return file.endsWith(`/${path}`) ? file.slice(0, -path.length) : null;
}

class PeekWidget extends WidgetType {
  constructor(
    readonly peek: Peek,
    readonly source: PeekSource,
  ) {
    super();
  }
  override eq(other: PeekWidget) {
    return other.peek === this.peek;
  }
  override get estimatedHeight() {
    return this.peek.message ? 74 : 230;
  }
  override ignoreEvent() {
    return true;
  }

  override toDOM(view: EditorView) {
    const { peek, source } = this;
    const uri = LSPPlugin.get(view)?.uri ?? '';
    const root = rootOf(uri, source.path);
    const box = document.createElement('div');
    box.className = 'cm-git-peek cm-peek';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', peek.kind === 'definition' ? 'Definition' : 'References');
    // The editor's own menu is about the text behind the block.
    box.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });

    const bar = document.createElement('div');
    bar.className = 'cm-git-peek-bar';
    const title = document.createElement('span');
    title.className = 'cm-git-peek-title';
    const name = document.createElement('span');
    name.className = 'cm-peek-name';
    const folder = document.createElement('span');
    folder.className = 'cm-peek-folder';
    title.append(name, folder);
    const count = document.createElement('span');
    count.className = 'cm-peek-count';
    const body = document.createElement('div');
    const button = (label: string, paths: string[], run: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = label;
      b.setAttribute('aria-label', label);
      b.className = 'cm-git-peek-icon';
      b.append(icon(paths));
      b.addEventListener('mousedown', (event) => {
        event.preventDefault();
        run();
      });
      return b;
    };

    const say = (text: string) => {
      const message = document.createElement('p');
      message.className = 'cm-peek-message';
      message.textContent = text;
      body.className = '';
      body.replaceChildren(message);
    };
    const pathOf = (place: Location) => {
      const file = uriPath(place.uri);
      return root && file.startsWith(root) ? file.slice(root.length) : null;
    };

    /** The place's file as it is now: unsaved text first. */
    const read = async (place: Location): Promise<Text | string> => {
      if (place.uri === uri) return view.state.doc;
      const path = pathOf(place);
      if (path === null) return 'This file is outside the project’s folder: AVA can’t show it here.';
      const open = fileView(path);
      if (open) return open.state.doc;
      const file = await api.readFile(source.projectId, path);
      if (file.text !== null) return Text.of(file.text.split('\n'));
      return file.binary ? 'This is a binary file.' : 'This file is too large to show here.';
    };

    const go = () => {
      const place = peek.places[peek.index];
      if (!place) return;
      if (place.uri === uri) {
        const anchor = positionIn(view.state.doc, place.range.start);
        view.dispatch({
          selection: { anchor },
          effects: [setPeek.of(null), EditorView.scrollIntoView(anchor, { y: 'center' })],
          userEvent: 'select.definition',
        });
        view.focus();
      } else if (openAbsolute(uriPath(place.uri), place.range.start.line + 1)) {
        view.dispatch({ effects: setPeek.of(null) });
      }
    };

    let shown: EditorView | null = null;
    let gone = false;
    let asked = 0;
    const show = async (step: number) => {
      const total = peek.places.length;
      peek.index = (peek.index + step + total) % total;
      const place = peek.places[peek.index];
      if (!place) return;
      asked += 1;
      const ask = asked;
      const path = pathOf(place) ?? uriPath(place.uri);
      const cut = path.lastIndexOf('/') + 1;
      name.textContent = path.slice(cut);
      folder.textContent = `${path.slice(0, cut).replace(/\/$/, '')}:${place.range.start.line + 1}`;
      count.textContent = `${peek.index + 1} of ${total}`;
      const text = await read(place).catch((error: unknown) => errorMessage(error));
      // Closed or moved on meanwhile.
      if (gone || ask !== asked) return;
      shown?.destroy();
      shown = null;
      if (typeof text === 'string') {
        say(text);
        view.requestMeasure();
        return;
      }
      body.className = 'cm-peek-body';
      body.replaceChildren();
      const made = this.editor(view, text, place, body, go);
      shown = made;
      void source.language(path).then((support) => {
        if (support && shown === made) made.dispatch({ effects: languageSlot.reconfigure(support) });
      });
      if (peek.focus || step !== 0) made.focus();
      peek.focus = false;
    };

    bar.append(title);
    if (peek.places.length > 1) {
      bar.append(
        count,
        button('Previous', ICONS.up, () => void show(-1)),
        button('Next', ICONS.down, () => void show(1)),
      );
    }
    bar.append(
      button('Close (Escape)', ICONS.close, () => {
        view.dispatch({ effects: setPeek.of(null) });
        view.focus();
      }),
    );
    box.append(bar, body);
    if (peek.message) {
      name.textContent = METHODS[peek.kind].none;
      say(peek.message);
    } else {
      body.className = 'cm-peek-body';
      void show(0);
    }

    // As wide as the editor shows, as git's peek, and it follows the window and the panels around it.
    const fit = () => {
      const left = view.scrollDOM.querySelector<HTMLElement>('.cm-gutters')?.offsetWidth ?? 0;
      const map = view.scrollDOM.querySelector<HTMLElement>(':scope > .cm-minimap-gutter')?.offsetWidth ?? 0;
      box.style.left = `${left}px`;
      box.style.width = `${Math.max(240, view.scrollDOM.clientWidth - left - map - 12)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(view.scrollDOM);
    cleanups.set(box, () => {
      gone = true;
      observer.disconnect();
      shown?.destroy();
    });
    return box;
  }

  /** The read-only editor on the place: its line in the middle, the name marked. */
  private editor(view: EditorView, doc: Text, place: Location, parent: HTMLElement, go: () => void): EditorView {
    const from = positionIn(doc, place.range.start);
    const to = Math.max(from, positionIn(doc, place.range.end));
    const mark = Decoration.mark({ class: 'cm-peek-target' });
    const close = () => {
      view.dispatch({ effects: setPeek.of(null) });
      view.focus();
      return true;
    };
    return new EditorView({
      parent,
      scrollTo: EditorView.scrollIntoView(from, { y: 'center' }),
      state: EditorState.create({
        doc,
        selection: { anchor: from },
        extensions: [
          Prec.highest(
            keymap.of([
              { key: 'Escape', run: close, stopPropagation: true },
              {
                key: 'Enter',
                run: () => {
                  go();
                  return true;
                },
              },
            ]),
          ),
          EditorView.domEventHandlers({
            dblclick: () => {
              go();
              return true;
            },
          }),
          lineNumbers(),
          highlightSpecialChars(),
          languageSlot.of([]),
          to > from ? EditorView.decorations.of(Decoration.set(mark.range(from, to))) : [],
          this.source.look,
          EditorState.readOnly.of(true),
          EditorState.tabSize.of(view.state.tabSize),
        ],
      }),
    });
  }

  override destroy(dom: HTMLElement) {
    cleanups.get(dom)?.();
  }
}

/** The line under which the block goes is the one its position is on, moved along with the edits. */
const peekField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, tr) => {
    for (const effect of tr.effects) {
      if (!effect.is(setPeek)) continue;
      const source = tr.state.facet(peekSource);
      if (!effect.value || !source) return Decoration.none;
      const { pos, peek } = effect.value;
      const widget = new PeekWidget(peek, source);
      const at = tr.state.doc.lineAt(Math.min(pos, tr.state.doc.length)).to;
      return Decoration.set(Decoration.widget({ widget, block: true, side: 1 }).range(at));
    }
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Asks the language server about the cursor's symbol and shows the answer under its line. */
const ask =
  (kind: Kind): Command =>
  (view) => {
    if (!view.state.facet(peekSource)) return false;
    const { method, capability } = METHODS[kind];
    const pos = view.state.selection.main.head;
    const show = (places: Location[], message: string | null) => {
      // The cursor went elsewhere while the server thought: the answer is no longer about it.
      if (!view.dom.isConnected || view.state.selection.main.head !== pos) return;
      view.dispatch({ effects: setPeek.of({ pos, peek: { kind, places, index: 0, message, focus: true } }) });
    };
    const plugin = LSPPlugin.get(view);
    // Known once the server is up; before, the question waits for it.
    const capabilities = plugin?.client.serverCapabilities;
    if (!plugin || (capabilities && !capabilities[capability])) {
      show([], 'No language server answers this for the file.');
      return true;
    }
    const word = view.state.wordAt(pos);
    const name = word ? `“${view.state.sliceDoc(word.from, word.to)}”` : 'what is at the cursor';
    plugin.client.sync();
    plugin.client
      .request<unknown, unknown>(method, {
        textDocument: { uri: plugin.uri },
        position: plugin.toPosition(pos),
        ...(kind === 'references' ? { context: { includeDeclaration: false } } : {}),
      })
      .then(
        (response) => {
          const places = locationsOf(response);
          show(places, places.length > 0 ? null : `The language server knows none for ${name}.`);
        },
        (error: unknown) => show([], errorMessage(error)),
      );
    return true;
  };

/** VS Code's Peek Definition (⌥F12) and Peek References: the code they lead to, read without leaving the line. */
export const peekDefinition = ask('definition');
export const peekReferences = ask('references');

/** The peek, for a file's editor. */
export function peek(source: PeekSource): Extension {
  return [
    gutterTheme,
    theme,
    peekSource.of(source),
    peekField,
    EditorView.domEventHandlers({
      keydown: (event, view) => {
        if (event.key !== 'Escape' || view.state.field(peekField).size === 0) return false;
        view.dispatch({ effects: setPeek.of(null) });
        return true;
      },
    }),
  ];
}
