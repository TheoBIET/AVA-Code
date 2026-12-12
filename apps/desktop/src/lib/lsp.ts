import {
  type LSPClientExtension,
  type Transport,
  type WorkspaceFile,
  findReferencesKeymap,
  hoverTooltips,
  jumpToDefinitionKeymap,
  LSPClient,
  LSPPlugin,
  renameKeymap,
  serverCompletion,
  signatureHelp,
  Workspace,
} from '@codemirror/lsp-client';
import type { Text } from '@codemirror/state';
import { type EditorView, keymap } from '@codemirror/view';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import DOMPurify from 'dompurify';

import { api, logFailure } from './api';
import { ideDiagnostics } from './native';

/** The server a file talks to (`lsp.rs`), or the command that installs one. */
export type LspSession =
  | { kind: 'ready'; id: string; name: string; rootUri: string; fileUri: string; languageId: string }
  | { kind: 'missing'; name: string; install: string }
  | { kind: 'none' };

/** A diagnostic as the server sends it: lines and characters from 0. */
type ServerDiagnostic = {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: number;
  message: string;
  source?: string;
};

/** A server with no open file is stopped after this long. */
const IDLE_STOP = 2 * 60_000;

const native = '__TAURI_INTERNALS__' in window;
const handlers = new Map<string, Set<(message: string) => void>>();
const clients = new Map<string, LSPClient>();
let listening = false;

function startListening() {
  if (listening || !native) return;
  listening = true;
  void listen<{ id: string; message: string | null }>('ava://lsp', ({ payload }) => {
    if (payload.message === null) {
      // The server stopped: the next file opened starts it again.
      clients.get(payload.id)?.disconnect();
      clients.delete(payload.id);
      handlers.delete(payload.id);
      return;
    }
    for (const handler of handlers.get(payload.id) ?? []) handler(payload.message);
  });
}

function transport(id: string): Transport {
  const set = new Set<(message: string) => void>();
  handlers.set(id, set);
  return {
    send: (message) => void invoke('lsp_send', { id, message }).catch(() => {}),
    subscribe: (handler) => set.add(handler),
    unsubscribe: (handler) => set.delete(handler),
  };
}

/** A file open in one or more editors (the same file in two groups): the first view talks to the server. */
class OpenFile implements WorkspaceFile {
  constructor(
    public uri: string,
    public languageId: string,
    public version: number,
    public doc: Text,
    public views: EditorView[],
  ) {}
  getView(main?: EditorView) {
    return main && this.views.includes(main) ? main : (this.views[0] ?? null);
  }
}

class Files extends Workspace {
  files: OpenFile[] = [];
  private versions: Record<string, number> = {};

  private next(uri: string) {
    this.versions[uri] = (this.versions[uri] ?? -1) + 1;
    return this.versions[uri];
  }

  override getFile(uri: string): OpenFile | null {
    return this.files.find((f) => f.uri === uri) ?? null;
  }

  syncFiles() {
    const out: ReturnType<Workspace['syncFiles']>[number][] = [];
    for (const file of this.files) {
      const [main, ...others] = file.views;
      const plugin = main && LSPPlugin.get(main);
      if (!main || !plugin) continue;
      // The other views hold the same text, kept in step by the editor: only the first one's edits are sent.
      for (const other of others) LSPPlugin.get(other)?.clear();
      const changes = plugin.unsyncedChanges;
      if (changes.empty) continue;
      out.push({ changes, file, prevDoc: file.doc });
      file.doc = main.state.doc;
      file.version = this.next(file.uri);
      plugin.clear();
    }
    return out;
  }

  openFile(uri: string, languageId: string, view: EditorView) {
    this.cancelIdle();
    const open = this.getFile(uri);
    if (open) {
      open.views.push(view);
      return;
    }
    const file = new OpenFile(uri, languageId, this.next(uri), view.state.doc, [view]);
    this.files.push(file);
    this.client.didOpen(file);
  }

  closeFile(uri: string, view: EditorView) {
    const file = this.getFile(uri);
    if (!file) return;
    file.views = file.views.filter((v) => v !== view);
    if (file.views.length > 0) return;
    this.files = this.files.filter((f) => f !== file);
    this.client.didClose(uri);
    diagnostics.delete(uri);
    diagnosticListeners.delete(uri);
    if (this.files.length === 0) this.idle();
    else this.cancelIdle();
  }

  private stopTimer: number | null = null;

  private cancelIdle() {
    if (this.stopTimer !== null) window.clearTimeout(this.stopTimer);
    this.stopTimer = null;
  }

  /** No file left open: the server goes after a while, and starts again with the next file. */
  private idle() {
    this.cancelIdle();
    this.stopTimer = window.setTimeout(() => {
      if (this.files.length > 0) return;
      for (const [id, client] of clients) {
        if (client !== this.client) continue;
        clients.delete(id);
        handlers.delete(id);
        client.disconnect();
        void invoke('lsp_stop', { id }).catch(() => {});
      }
    }, IDLE_STOP);
  }

  override async displayFile(uri: string): Promise<EditorView | null> {
    const path = decodeURIComponent(uri.replace(/^file:\/\//, ''));
    if (!opener?.(path, null)) return null;
    // The editor opens the file, then its view joins the server.
    for (let i = 0; i < 40; i++) {
      const view = this.getFile(uri)?.getView();
      if (view) return view;
      await new Promise((resolve) => setTimeout(resolve, 75));
    }
    return null;
  }
}

/** Opens a file (absolute path) in the editor, at a line; false when it is not the project's. */
type Opener = (path: string, line: number | null) => boolean;
let opener: Opener | null = null;
export function setLspOpener(open: Opener | null) {
  opener = open;
}
export const openAbsolute = (path: string, line: number | null) => opener?.(path, line) ?? false;

const diagnostics = new Map<string, ServerDiagnostic[]>();
const diagnosticListeners = new Map<string, Set<() => void>>();

/** The server's problems, kept apart so the editor shows them with the linters' (`lint.rs`). */
const liveDiagnostics: LSPClientExtension = {
  clientCapabilities: { textDocument: { publishDiagnostics: { versionSupport: true } } },
  notificationHandlers: {
    'textDocument/publishDiagnostics': (
      client,
      params: { uri: string; version?: number | null; diagnostics: ServerDiagnostic[] },
    ) => {
      const file = client.workspace.getFile(params.uri);
      if (file && params.version != null && params.version !== file.version) return true;
      diagnostics.set(params.uri, params.diagnostics);
      ideDiagnostics(
        params.uri,
        'lsp',
        params.diagnostics.map((d) => ({
          message: d.message,
          severity: (['Error', 'Error', 'Warning', 'Information', 'Hint'] as const)[d.severity ?? 1] ?? 'Error',
          range: d.range,
          ...(d.source ? { source: d.source } : {}),
        })),
      );
      for (const listener of diagnosticListeners.get(params.uri) ?? []) listener();
      return true;
    },
  },
};

const SEVERITY = ['error', 'error', 'warning', 'info', 'info'] as const;

/** The server's problems for the view's file, as CodeMirror places them in its current text. */
export function lspDiagnostics(view: EditorView, uri: string) {
  const plugin = LSPPlugin.get(view);
  const list = diagnostics.get(uri);
  if (!plugin || !list) return [];
  return list.map((item) => ({
    from: plugin.unsyncedChanges.mapPos(plugin.fromPosition(item.range.start, plugin.syncedDoc)),
    to: plugin.unsyncedChanges.mapPos(plugin.fromPosition(item.range.end, plugin.syncedDoc)),
    severity: SEVERITY[item.severity ?? 1] ?? 'error',
    message: item.message,
    source: item.source,
  }));
}

export function onLspDiagnostics(uri: string, listener: () => void): () => void {
  const set = diagnosticListeners.get(uri) ?? new Set();
  diagnosticListeners.set(uri, set);
  set.add(listener);
  return () => set.delete(listener);
}

function clientFor(session: Extract<LspSession, { kind: 'ready' }>): LSPClient {
  const known = clients.get(session.id);
  if (known) return known;
  startListening();
  const client = new LSPClient({
    rootUri: session.rootUri,
    workspace: (c) => new Files(c),
    timeout: 10_000,
    // Hover text comes from the code's comments, the dependencies' included: never run what it holds.
    sanitizeHTML: (html) => DOMPurify.sanitize(html),
    extensions: [
      serverCompletion(),
      hoverTooltips(),
      signatureHelp(),
      // F12, ⇧F12, F2; formatting stays the project's own formatter (⌥⇧F).
      keymap.of([...jumpToDefinitionKeymap, ...findReferencesKeymap, ...renameKeymap]),
      liveDiagnostics,
    ],
  }).connect(transport(session.id));
  clients.set(session.id, client);
  return client;
}

/** The language server's support for a file: started if needed; null with the session when there is none. */
export async function languageServer(projectId: string, path: string) {
  const session = await api
    .lspStart(projectId, path)
    .catch(logFailure<LspSession>('Couldn’t start the language server', { kind: 'none' }));
  if (session.kind !== 'ready' || !native) return { session, extension: null, uri: null };
  const client = clientFor(session);
  return { session, extension: client.plugin(session.fileUri, session.languageId), uri: session.fileUri };
}
