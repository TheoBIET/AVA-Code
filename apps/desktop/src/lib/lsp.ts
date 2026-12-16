import {
  type LSPClientExtension,
  type Transport,
  type WorkspaceFile,
  closeReferencePanel,
  hoverTooltips,
  LSPClient,
  LSPPlugin,
  signatureHelp,
  Workspace,
} from '@codemirror/lsp-client';
import type { Text } from '@codemirror/state';
import { type EditorView, keymap } from '@codemirror/view';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import DOMPurify from 'dompurify';

import { api, errorMessage, logFailure } from './api';
import { setRawDiagnostics } from './codeActions';
import { rememberCompletions, serverCompletionWithImports } from './completion';
import { forgetServer, notePublished, type ServerProblem } from './lspProblems';
import { isRecord, serverRequest, settingsSection, type ServerRequest, type WorkspaceEdit } from './lspProtocol';
import { ideDiagnostics } from './native';
import { applyWorkspaceEdit } from './workspaceEdit';

/** The server a file talks to (`lsp.rs`), or how AVA would install one (`lsp_servers.rs`). */
export type LspSession =
  | {
      kind: 'ready';
      id: string;
      name: string;
      rootUri: string;
      fileUri: string;
      languageId: string;
      /** Its key in settings.json (`languageServers.<language>`). */
      language: string;
      initializationOptions: unknown;
      /** What the server reads through `workspace/configuration`. */
      settings: unknown;
    }
  | {
      kind: 'missing';
      name: string;
      language: string;
      /** The language as shown: "YAML", "C/C++". */
      label: string;
      /** What AVA would run, or why it cannot (no Node, no Go…). */
      plan: { how: string; blocked: string | null };
    }
  | { kind: 'off'; name: string; label: string }
  | { kind: 'none' };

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
      const stopped = clients.get(payload.id);
      if (stopped) forgetServer(stopped);
      stopped?.disconnect();
      clients.delete(payload.id);
      handlers.delete(payload.id);
      return;
    }
    // CodeMirror's client answers every request from the server "not implemented": the ones editors need are
    // answered here.
    const request = serverRequest(payload.message);
    if (request && ANSWERED.has(request.method)) {
      void answer(payload.id, request);
      return;
    }
    for (const handler of handlers.get(payload.id) ?? []) handler(payload.message);
  });
}

function send(id: string, message: unknown) {
  void invoke('lsp_send', { id, message: JSON.stringify(message) }).catch(() => {});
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

const ANSWERED = new Set([
  'workspace/configuration',
  'workspace/workspaceFolders',
  'workspace/applyEdit',
  'client/registerCapability',
  'client/unregisterCapability',
  'window/workDoneProgress/create',
  'window/showMessageRequest',
]);

/** What each running server was told: its settings and folder. */
const sessions = new Map<string, Extract<LspSession, { kind: 'ready' }>>();

async function answer(id: string, request: ServerRequest) {
  const session = sessions.get(id);
  let result: unknown = null;
  const params = isRecord(request.params) ? request.params : {};
  if (request.method === 'workspace/configuration') {
    const items = Array.isArray(params.items) ? (params.items as unknown[]) : [];
    result = items.map((item) =>
      settingsSection(session?.settings, isRecord(item) && typeof item.section === 'string' ? item.section : undefined),
    );
  } else if (request.method === 'workspace/workspaceFolders') {
    result = session ? [{ uri: session.rootUri, name: session.rootUri.split('/').pop() ?? '' }] : null;
  } else if (request.method === 'workspace/applyEdit') {
    const client = clients.get(id);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the server's WorkspaceEdit, as LSP defines it
    const edit = isRecord(params.edit) ? (params.edit as WorkspaceEdit) : null;
    result = { applied: client && edit ? await applyWorkspaceEdit(client, edit) : false };
  }
  send(id, { jsonrpc: '2.0', id: request.id, result });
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
        forgetServer(client);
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

const diagnostics = new Map<string, ServerProblem[]>();
const diagnosticListeners = new Map<string, Set<() => void>>();

/** The server's problems, kept apart so the editor shows them with the linters' (`lint.rs`). */
const liveDiagnostics: LSPClientExtension = {
  clientCapabilities: { textDocument: { publishDiagnostics: { versionSupport: true } } },
  notificationHandlers: {
    'textDocument/publishDiagnostics': (
      client,
      params: { uri: string; version?: number | null; diagnostics: ServerProblem[] },
    ) => {
      const file = client.workspace.getFile(params.uri);
      if (file && params.version != null && params.version !== file.version) return true;
      diagnostics.set(params.uri, params.diagnostics);
      const id = [...clients].find(([, c]) => c === client)?.[0];
      notePublished(client, sessions.get(id ?? '')?.language ?? '', params.uri, params.diagnostics);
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

setRawDiagnostics((uri) => diagnostics.get(uri) ?? []);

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

/** What AVA's client can do beyond CodeMirror's: settings, folders, edits across files, code actions. */
const editorCapabilities: LSPClientExtension = {
  clientCapabilities: {
    textDocument: {
      codeAction: {
        dynamicRegistration: false,
        isPreferredSupport: true,
        disabledSupport: true,
        dataSupport: true,
        resolveSupport: { properties: ['edit'] },
        codeActionLiteralSupport: {
          codeActionKind: {
            valueSet: [
              '',
              'quickfix',
              'refactor',
              'refactor.extract',
              'refactor.inline',
              'refactor.rewrite',
              'source',
              'source.organizeImports',
              'source.fixAll',
            ],
          },
        },
      },
      completion: {
        completionItem: { resolveSupport: { properties: ['additionalTextEdits', 'documentation', 'detail'] } },
      },
    },
    workspace: {
      configuration: true,
      workspaceFolders: true,
      didChangeConfiguration: { dynamicRegistration: false },
      applyEdit: true,
      workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'] },
      executeCommand: {},
    },
  },
};

function clientFor(session: Extract<LspSession, { kind: 'ready' }>): LSPClient {
  const known = clients.get(session.id);
  if (known) return known;
  startListening();
  sessions.set(session.id, session);
  const client = new LSPClient({
    rootUri: session.rootUri,
    initializationOptions: session.initializationOptions ?? undefined,
    workspace: (c) => new Files(c),
    timeout: 10_000,
    // Hover text comes from the code's comments, the dependencies' included: never run what it holds.
    sanitizeHTML: (html) => DOMPurify.sanitize(html),
    extensions: [
      serverCompletionWithImports(),
      hoverTooltips(),
      signatureHelp(),
      // F12, ⇧F12 and F2 are the table's (lib/commands.ts); Escape closes the references.
      keymap.of([{ key: 'Escape', run: closeReferencePanel }]),
      liveDiagnostics,
      editorCapabilities,
    ],
  }).connect(transport(session.id));
  clients.set(session.id, client);
  rememberCompletions(client);
  // Servers that read pushed settings (JSON's schemas) get them once they are up.
  if (session.settings) {
    void client.initializing.then(
      () => client.notification('workspace/didChangeConfiguration', { settings: session.settings }),
      () => {},
    );
  }
  return client;
}

// ---- Installing a missing server ------------------------------------------------------------------------------

/** Where an install is, by language: running (what it does), done, or failed (why). */
export type InstallState = { state: 'running' | 'done' | 'failed'; message: string };

const installs = new Map<string, InstallState>();
const installListeners = new Set<() => void>();
let installListening = false;

let installsVersion = 0;
/** Moves on every change of an install or a notice: for `useSyncExternalStore`. */
export const installsChanged = () => installsVersion;

function changed() {
  installsVersion += 1;
  for (const listener of installListeners) listener();
}

function setInstall(language: string, state: InstallState) {
  installs.set(language, state);
  changed();
}

export function installState(language: string): InstallState | undefined {
  return installs.get(language);
}

/** Calls back on every step of every install; returns the unsubscribe. */
export function onInstalls(listener: () => void): () => void {
  installListeners.add(listener);
  if (!installListening && native) {
    installListening = true;
    void listen<{ language: string; state: InstallState['state']; message: string }>(
      'ava://lsp-install',
      ({ payload }) => setInstall(payload.language, { state: payload.state, message: payload.message }),
    );
  }
  return () => installListeners.delete(listener);
}

/** Installs the language's server into AVA's own folder; its editors pick it up once done. */
export async function installServer(language: string, name: string) {
  setInstall(language, { state: 'running', message: `Installing ${name}…` });
  try {
    await api.lspInstall(language);
    setInstall(language, { state: 'done', message: `${name} is installed.` });
  } catch (error) {
    logFailure(`Couldn’t install ${name}`)(error);
    setInstall(language, { state: 'failed', message: errorMessage(error) });
  }
}

/** Missing servers the user said "Not now" to, until AVA restarts. */
const dismissed = new Set<string>();
export const isDismissed = (language: string) => dismissed.has(language);
export function dismissInstall(language: string) {
  dismissed.add(language);
  changed();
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
