import type { LSPClient } from '@codemirror/lsp-client';

/**
 * What the language servers published, for any file of the folder, open or not (rust-analyzer checks the whole
 * workspace): what the Problems view adds to the linters'. A server's word on a file stands until it says otherwise or
 * stops, so closing the file changes nothing here.
 */

/** A diagnostic as a server sends it: lines and characters from 0. */
export type ServerProblem = {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  /** 1 error, 2 warning, 3 information, 4 hint. */
  severity?: number;
  code?: number | string;
  message: string;
  source?: string;
};

/** One file's, from one server. */
export type Published = {
  /** Absolute. */
  path: string;
  /** The server's language, its key in settings.json: `typescript`, `rust`. */
  language: string;
  /** The file is open in an editor: the server follows it as it is typed. */
  open: boolean;
  list: ServerProblem[];
};

const published = new Map<string, { client: LSPClient; language: string; list: ServerProblem[] }>();
const listeners = new Set<() => void>();
let version = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

// rust-analyzer publishes hundreds of files in a burst: the view hears of it once.
function changed() {
  timer ??= setTimeout(() => {
    timer = null;
    version += 1;
    for (const listener of listeners) listener();
  }, 150);
}

export function notePublished(client: LSPClient, language: string, uri: string, list: ServerProblem[]) {
  published.set(uri, { client, language, list });
  changed();
}

/** The server stopped: nothing it said is kept up to date any more. */
export function forgetServer(client: LSPClient) {
  for (const [uri, entry] of published) if (entry.client === client) published.delete(uri);
  changed();
}

export function onPublished(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Moves on with every change: for `useSyncExternalStore`. */
export const publishedVersion = () => version;

export function publishedProblems(): Published[] {
  return [...published].map(([uri, { client, language, list }]) => ({
    path: decodeURIComponent(uri.replace(/^file:\/\//, '')),
    language,
    open: client.workspace.getFile(uri) !== null,
    list,
  }));
}
