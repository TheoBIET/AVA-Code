// The language server protocol's pure parts: positions and edits, server requests, the order of code actions. No
// editor, no Tauri: tested in Node (`lspProtocol.test.ts`).

/** A position as LSP counts it: lines and UTF-16 characters from 0. */
export type Position = { line: number; character: number };
export type Range = { start: Position; end: Position };
export type TextEdit = { range: Range; newText: string };

type FileOptions = { overwrite?: boolean; ignoreIfExists?: boolean; ignoreIfNotExists?: boolean; recursive?: boolean };
type DocumentChange =
  | { textDocument: { uri: string; version?: number | null }; edits: TextEdit[] }
  | { kind: 'create'; uri: string; options?: FileOptions }
  | { kind: 'rename'; oldUri: string; newUri: string; options?: FileOptions }
  | { kind: 'delete'; uri: string; options?: FileOptions };

/** A server's edit of the workspace (a quick fix, a rename, organize imports). */
export type WorkspaceEdit = {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: DocumentChange[];
};

/** One step of a workspace edit, in order, files as absolute paths. */
export type FileOperation =
  | { kind: 'edit'; path: string; edits: TextEdit[] }
  | { kind: 'create'; path: string; overwrite: boolean; ignoreIfExists: boolean }
  | { kind: 'rename'; from: string; to: string; overwrite: boolean; ignoreIfExists: boolean }
  | { kind: 'delete'; path: string; recursive: boolean; ignoreIfNotExists: boolean };

/** The file a `file://` URI names. */
export function uriPath(uri: string): string {
  return decodeURIComponent(uri.replace(/^file:\/\//, ''));
}

/** The steps of an edit: `documentChanges` when the server sent them (they keep their order), else `changes`. */
export function operations(edit: WorkspaceEdit): FileOperation[] {
  if (edit.documentChanges) {
    return edit.documentChanges.flatMap((change): FileOperation[] => {
      if ('textDocument' in change) {
        return change.edits.length > 0
          ? [{ kind: 'edit', path: uriPath(change.textDocument.uri), edits: change.edits }]
          : [];
      }
      const options = change.options ?? {};
      if (change.kind === 'create') {
        return [
          {
            kind: 'create',
            path: uriPath(change.uri),
            overwrite: options.overwrite ?? false,
            ignoreIfExists: options.ignoreIfExists ?? false,
          },
        ];
      }
      if (change.kind === 'rename') {
        return [
          {
            kind: 'rename',
            from: uriPath(change.oldUri),
            to: uriPath(change.newUri),
            overwrite: options.overwrite ?? false,
            ignoreIfExists: options.ignoreIfExists ?? false,
          },
        ];
      }
      return [
        {
          kind: 'delete',
          path: uriPath(change.uri),
          recursive: options.recursive ?? false,
          ignoreIfNotExists: options.ignoreIfNotExists ?? false,
        },
      ];
    });
  }
  return Object.entries(edit.changes ?? {})
    .filter(([, edits]) => edits.length > 0)
    .map(([uri, edits]) => ({ kind: 'edit', path: uriPath(uri), edits }));
}

/** The offset of an LSP position in a text (JavaScript strings count UTF-16, as LSP does). */
export function offsetOf(text: string, position: Position): number {
  let offset = 0;
  for (let line = 0; line < position.line; line++) {
    const next = text.indexOf('\n', offset);
    if (next < 0) return text.length;
    offset = next + 1;
  }
  const end = text.indexOf('\n', offset);
  const lineEnd = end < 0 ? text.length : end;
  return Math.min(offset + position.character, lineEnd);
}

/** The text with the edits made, all of them placed in the text as given (LSP's rule). */
export function applyTextEdits(text: string, edits: TextEdit[]): string {
  const placed = edits
    .map((edit, index) => ({
      from: offsetOf(text, edit.range.start),
      to: offsetOf(text, edit.range.end),
      insert: edit.newText,
      index,
    }))
    // From the end, so earlier offsets stay right; inserts at one place keep the order they came in.
    .sort((a, b) => b.from - a.from || b.index - a.index);
  let out = text;
  for (const edit of placed) out = out.slice(0, edit.from) + edit.insert + out.slice(Math.max(edit.from, edit.to));
  return out;
}

/** A place in a file, as a definition or a reference is given. */
export type Location = { uri: string; range: Range };

const isPosition = (value: unknown): value is Position =>
  isRecord(value) && typeof value.line === 'number' && typeof value.character === 'number';
const isRange = (value: unknown): value is Range => isRecord(value) && isPosition(value.start) && isPosition(value.end);

/** The places in a server's answer (one, a list, links, or nothing), each once. */
export function locationsOf(response: unknown): Location[] {
  const seen = new Set<string>();
  return (Array.isArray(response) ? (response as unknown[]) : [response]).flatMap((item): Location[] => {
    if (!isRecord(item)) return [];
    const uri = item.uri ?? item.targetUri;
    const range = item.range ?? item.targetSelectionRange ?? item.targetRange;
    if (typeof uri !== 'string' || !isRange(range)) return [];
    const key = `${uri}#${range.start.line}:${range.start.character}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ uri, range }];
  });
}

// ---- Server requests ----------------------------------------------------------------------------------------------

export type ServerRequest = { id: number | string; method: string; params?: unknown };

/** A request from the server (it has an id and a method), else null. */
export function serverRequest(message: string): ServerRequest | null {
  // Most messages are answers and notifications: no parsing for them.
  if (!message.includes('"method"') || !message.includes('"id"')) return null;
  try {
    const value: unknown = JSON.parse(message);
    if (typeof value !== 'object' || value === null || !('method' in value) || !('id' in value)) return null;
    const { id, method, params } = value as { id: unknown; method: unknown; params?: unknown };
    if ((typeof id !== 'number' && typeof id !== 'string') || typeof method !== 'string') return null;
    return { id, method, params };
  } catch {
    return null;
  }
}

/** The part of the settings a `workspace/configuration` item asks for (`json.schemas`), null when absent. */
export function settingsSection(settings: unknown, section: string | undefined): unknown {
  if (!section) return settings ?? null;
  let value: unknown = settings;
  for (const key of section.split('.')) {
    if (!isRecord(value) || !(key in value)) return null;
    value = value[key];
  }
  return value ?? null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---- Code actions -------------------------------------------------------------------------------------------------

/** What the order of code actions reads. */
type Ranked = { kind: string; preferred: boolean; disabled: string | null };

/** The order the menu lists them in: quick fixes (preferred first), refactors, source actions. */
function group(kind: string): number {
  if (kind.startsWith('quickfix')) return 0;
  if (kind.startsWith('refactor')) return 2;
  if (kind.startsWith('source')) return 3;
  return 1;
}

export function rank(action: Ranked): number {
  return group(action.kind) * 10 + (action.preferred ? 0 : 1) + (action.disabled ? 5 : 0);
}

export function sortActions<T extends Ranked>(actions: T[]): T[] {
  return actions
    .map((action, index) => ({ action, index }))
    .sort((a, b) => rank(a.action) - rank(b.action) || a.index - b.index)
    .map(({ action }) => action);
}

/** The menu's word for a kind. */
export function kindLabel(kind: string): string {
  if (kind.startsWith('quickfix')) return 'Quick fix';
  if (kind.startsWith('refactor.extract')) return 'Extract';
  if (kind.startsWith('refactor.inline')) return 'Inline';
  if (kind.startsWith('refactor.rewrite')) return 'Rewrite';
  if (kind.startsWith('refactor')) return 'Refactor';
  if (kind.startsWith('source.organizeImports')) return 'Imports';
  if (kind.startsWith('source.fixAll')) return 'Fix all';
  if (kind.startsWith('source')) return 'Source';
  return '';
}
