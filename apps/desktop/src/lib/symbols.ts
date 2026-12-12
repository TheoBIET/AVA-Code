import { LSPPlugin } from '@codemirror/lsp-client';
import type { EditorView } from '@codemirror/view';

/** A symbol of a file (a function, a class, a type…), where it starts in that file's editor. */
export type FileSymbol = {
  name: string;
  kind: string;
  detail: string | null;
  from: number;
  line: number;
  depth: number;
};

/** A symbol of the whole workspace, from the language server: its file (absolute) and line. */
export type WorkspaceSymbol = { name: string; kind: string; container: string | null; path: string; line: number };

// Each open file's editor, by path (the last one made, when a file is open in two groups): the Outline reads it.
const fileViews = new Map<string, EditorView>();
const viewListeners = new Set<() => void>();

/** A file's editor was made (`view`) or went (null, with the one that went). */
export function trackFileView(path: string, view: EditorView | null, gone?: EditorView | null) {
  if (view) fileViews.set(path, view);
  else if (fileViews.get(path) === gone) fileViews.delete(path);
  for (const listener of viewListeners) listener();
}
export const fileView = (path: string) => fileViews.get(path) ?? null;
export function onFileViews(listener: () => void): () => void {
  viewListeners.add(listener);
  return () => viewListeners.delete(listener);
}

// The editor last focused: the palette's symbols are this file's.
let focused: EditorView | null = null;
export function noteFocus(view: EditorView) {
  focused = view;
}
export function forgetView(view: EditorView) {
  if (focused === view) focused = null;
}
export const focusedEditor = () => (focused && focused.dom.isConnected ? focused : null);

const KINDS: Record<number, string> = {
  1: 'file',
  2: 'module',
  3: 'namespace',
  4: 'package',
  5: 'class',
  6: 'method',
  7: 'property',
  8: 'field',
  9: 'constructor',
  10: 'enum',
  11: 'interface',
  12: 'function',
  13: 'variable',
  14: 'constant',
  15: 'string',
  16: 'number',
  17: 'boolean',
  18: 'array',
  19: 'object',
  20: 'key',
  21: 'null',
  22: 'member',
  23: 'struct',
  24: 'event',
  25: 'operator',
  26: 'type',
};

type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type DocumentSymbol = {
  name: string;
  detail?: string;
  kind: number;
  selectionRange: Range;
  children?: DocumentSymbol[];
};
type SymbolInformation = {
  name: string;
  kind: number;
  containerName?: string;
  location: { uri: string; range: Range };
};

/** The file's symbols: from its language server, else from the lines that declare something. */
export async function documentSymbols(view: EditorView): Promise<FileSymbol[]> {
  const plugin = LSPPlugin.get(view);
  if (plugin?.client.serverCapabilities?.documentSymbolProvider) {
    try {
      plugin.client.sync();
      const result = await plugin.client.request<unknown, (DocumentSymbol | SymbolInformation)[] | null>(
        'textDocument/documentSymbol',
        { textDocument: { uri: plugin.uri } },
      );
      const out: FileSymbol[] = [];
      const walk = (symbol: DocumentSymbol | SymbolInformation, depth: number) => {
        const range = 'selectionRange' in symbol ? symbol.selectionRange : symbol.location.range;
        const from = Math.min(plugin.fromPosition(range.start), view.state.doc.length);
        out.push({
          name: symbol.name,
          kind: KINDS[symbol.kind] ?? 'symbol',
          detail: ('selectionRange' in symbol ? symbol.detail : symbol.containerName) ?? null,
          from,
          line: view.state.doc.lineAt(from).number,
          depth,
        });
        if ('children' in symbol) for (const child of symbol.children ?? []) walk(child, depth + 1);
      };
      for (const symbol of result ?? []) walk(symbol, 0);
      return out.sort((a, b) => a.from - b.from);
    } catch {
      // The guess below, then.
    }
  }
  return guessSymbols(view);
}

/** Declarations found by their keywords, for files without a language server. */
const DECLARATION =
  /^(\s*)(?:export\s+)?(?:default\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:abstract\s+)?(function\*?|class|interface|type|enum|const|let|fn|struct|trait|impl|mod|def|func)\s+([A-Za-z_$][\w$]*)/;

function guessSymbols(view: EditorView): FileSymbol[] {
  const doc = view.state.doc;
  const out: FileSymbol[] = [];
  const lines = Math.min(doc.lines, 20_000);
  for (let n = 1; n <= lines; n++) {
    const line = doc.line(n);
    const m = DECLARATION.exec(line.text);
    if (!m) continue;
    const [, indent = '', keyword = '', name = ''] = m;
    // A constant only at the top level: the others are a function's locals.
    if ((keyword === 'const' || keyword === 'let') && indent.length > 0) continue;
    out.push({
      name,
      kind: keyword.replace('*', ''),
      detail: null,
      from: line.from + line.text.indexOf(name, indent.length),
      line: n,
      depth: Math.min(3, Math.floor(indent.replace(/\t/g, '  ').length / 2)),
    });
  }
  return out;
}

/** The workspace's symbols matching a query, from the focused file's language server. */
export async function workspaceSymbols(query: string): Promise<WorkspaceSymbol[]> {
  const view = focusedEditor();
  const plugin = view && LSPPlugin.get(view);
  if (!plugin?.client.serverCapabilities?.workspaceSymbolProvider) return [];
  const result = await plugin.client
    .request<unknown, SymbolInformation[] | null>('workspace/symbol', { query })
    .catch(() => null);
  return (result ?? []).slice(0, 200).map((s) => ({
    name: s.name,
    kind: KINDS[s.kind] ?? 'symbol',
    container: s.containerName ?? null,
    path: decodeURIComponent(s.location.uri.replace(/^file:\/\//, '')),
    line: s.location.range.start.line + 1,
  }));
}

/** Moves the editor's cursor to a symbol and shows it. */
export function revealSymbol(view: EditorView, symbol: FileSymbol) {
  view.dispatch({ selection: { anchor: symbol.from }, scrollIntoView: true });
  view.focus();
}
