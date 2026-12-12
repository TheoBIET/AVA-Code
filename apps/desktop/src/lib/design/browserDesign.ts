/*
 * The in-memory stand-in for the design backend in `pnpm dev:web`: documents kept per project and file, snapshot undo
 * and redo, and the same `DesignState` the backend emits. Demo grade: `applyBrowser` validates nothing beyond what a
 * missing node makes impossible. The real rules live in `src-tauri/src/design/change.rs`.
 */
import { SAMPLE_DESIGN_FILE, SAMPLE_DESIGN_PROJECT, sampleDesign } from '../sampleData';
import {
  DESIGN_MOVED,
  NO_DESIGN_YET,
  type CaptureRequest,
  type CaptureSource,
  type Change,
  type DesignFile,
  type DesignState,
  type Doc,
  type HistoryItem,
  type Node,
  type RepoTokens,
} from './types';

const DEFAULT_FILE = 'design/app.design.json';
const BROWSER_ROOT = '/browser';

type Entry = {
  doc: Doc;
  /** Snapshots to go back to, oldest first; each carries the history item that produced the state after it. */
  undo: { doc: Doc; item: HistoryItem }[];
  redo: { doc: Doc; item: HistoryItem }[];
  revision: number;
};

let entries = new Map<string, Entry>();
const listeners = new Set<(state: DesignState) => void>();

const clone = <T>(value: T): T => structuredClone(value);
const fileOf = (k: string) => k.split('\n')[1] ?? DEFAULT_FILE;
const key = (projectId: string, file: string | null) => `${projectId}\n${file ?? DEFAULT_FILE}`;

function seed(): Map<string, Entry> {
  return new Map([
    [key(SAMPLE_DESIGN_PROJECT, SAMPLE_DESIGN_FILE), { doc: sampleDesign(), undo: [], redo: [], revision: 0 }],
  ]);
}
entries = seed();

/** Puts the sample back, for tests. */
export function resetBrowserDesign() {
  entries = seed();
}

/** Calls `listener` with every state the stand-in emits; returns the unsubscribe. */
export function subscribeBrowserDesign(listener: (state: DesignState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const captureListeners = new Set<(request: CaptureRequest) => void>();
type CaptureAnswer = { png: string | null; error: string | null; width: number | null; height: number | null };
const captures = new Map<string, (answer: CaptureAnswer) => void>();

/** Calls `listener` with every screenshot the dev helper asks for; returns the unsubscribe. */
export function subscribeBrowserCapture(listener: (request: CaptureRequest) => void): () => void {
  captureListeners.add(listener);
  return () => captureListeners.delete(listener);
}

function stateOf(
  k: string,
  entry: Entry,
  made: { author: string; label: string; touched: string[] } | null = null,
): DesignState {
  const relative = fileOf(k);
  return {
    file: `${BROWSER_ROOT}/${relative}`,
    relative,
    revision: entry.revision,
    doc: clone(entry.doc),
    broken: null,
    canUndo: entry.undo.length > 0,
    canRedo: entry.redo.length > 0,
    author: made?.author ?? null,
    label: made?.label ?? null,
    touched: made?.touched ?? [],
  };
}

function emit(state: DesignState): DesignState {
  for (const listener of listeners) listener(state);
  return state;
}

/** Refuses a hand edit meant for another file than `k`'s, as the backend does when the view's copy moved. */
function expectFile(k: string, expected: string) {
  if (expected !== `${BROWSER_ROOT}/${fileOf(k)}`) throw DESIGN_MOVED;
}

const entryOf = (projectId: string, file: string | null): [string, Entry] => {
  const k = key(projectId, file);
  const entry = entries.get(k);
  if (!entry) throw NO_DESIGN_YET;
  return [k, entry];
};

/** The ids a batch adds or changes, each once. */
function touchedBy(changes: Change[]): string[] {
  const ids: string[] = [];
  for (const change of changes) {
    let id: string | null = null;
    if ('node' in change) id = change.node.id;
    else if ('id' in change) id = change.id;
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function nodeOf(doc: Doc, id: string): Node {
  const node = doc.nodes[id];
  if (!node) throw `Node "${id}" does not exist.`;
  return node;
}

/** Takes `id` out of whichever list names it (its parent's children or a page's). */
function detach(doc: Doc, id: string) {
  const node = nodeOf(doc, id);
  if (node.parent) {
    const parent = doc.nodes[node.parent];
    if (parent) parent.children = (parent.children ?? []).filter((c) => c !== id);
  } else for (const page of doc.pages) page.children = page.children.filter((c) => c !== id);
}

function attach(doc: Doc, id: string, parent: string | null, page: string | null, index: number | null) {
  const target = doc.pages.find((p) => p.id === page) ?? doc.pages[0];
  const list = parent ? (nodeOf(doc, parent).children ??= []) : target?.children;
  if (!list) throw 'The design has no pages.';
  list.splice(index ?? list.length, 0, id);
  nodeOf(doc, id).parent = parent;
}

/** A top-level node without a position goes right of the rightmost screen, 80 px away, like the backend does. */
function nextScreenX(doc: Doc): number {
  let right: number | null = null;
  for (const page of doc.pages)
    for (const id of page.children) {
      const n = doc.nodes[id];
      if (n) right = Math.max(right ?? -Infinity, (n.x ?? 0) + (n.width ?? 0));
    }
  return right === null ? 0 : right + 80;
}

function removeTree(doc: Doc, id: string) {
  for (const child of nodeOf(doc, id).children ?? []) removeTree(doc, child);
  delete doc.nodes[id];
}

/** Applies a batch to a copy of `doc`. Throws when a change names a node that is not there. */
export function applyBrowser(doc: Doc, changes: Change[]): Doc {
  const next = clone(doc);
  for (const change of changes) {
    switch (change.op) {
      case 'add': {
        const node = clone(change.node);
        node.parent = change.parent ?? null;
        if (change.parent) nodeOf(next, change.parent);
        else {
          node.x ??= nextScreenX(next);
          node.y ??= 0;
        }
        next.nodes[node.id] = node;
        attach(next, node.id, change.parent ?? null, change.page ?? null, change.index ?? null);
        break;
      }
      case 'set': {
        const node = nodeOf(next, change.id) as Record<string, unknown>;
        if (change.value === null) delete node[change.attr];
        else node[change.attr] = clone(change.value);
        break;
      }
      case 'remove':
        nodeOf(next, change.id);
        detach(next, change.id);
        removeTree(next, change.id);
        break;
      case 'move':
        detach(next, change.id);
        attach(next, change.id, change.parent ?? null, change.page ?? null, change.index ?? null);
        break;
      case 'put':
        next.nodes[change.node.id] = clone(change.node);
        break;
      case 'delete':
        delete next.nodes[change.id];
        break;
      case 'setPages':
        next.pages = clone(change.pages);
        break;
      case 'setToken': {
        const set = next.tokens[change.mode];
        if (change.value == null) delete set[change.name];
        else set[change.name] = change.value;
        break;
      }
      case 'setThemeFiles':
        next.themeFiles = [...change.files];
        break;
    }
  }
  return next;
}

const screensOf = (doc: Doc) => doc.pages.reduce((sum, page) => sum + page.children.length, 0);
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** What `api.design*` calls in the browser. */
export const browserDesign = {
  async files(projectId: string): Promise<DesignFile[]> {
    return [...entries]
      .filter(([k]) => k.startsWith(`${projectId}\n`))
      .map(([k, e]) => ({ relative: fileOf(k), screens: screensOf(e.doc) }))
      .sort((a, b) => a.relative.localeCompare(b.relative));
  },
  async open(projectId: string, file: string | null): Promise<DesignState> {
    const [k, entry] = entryOf(projectId, file);
    return stateOf(k, entry);
  },
  async path(file: string | null): Promise<string> {
    return `${BROWSER_ROOT}/${file ?? DEFAULT_FILE}`;
  },
  async create(projectId: string, name: string): Promise<DesignState> {
    const s = slug(name);
    if (!s) throw 'Name the design.';
    const k = key(projectId, `design/${s}.design.json`);
    if (entries.has(k)) throw 'This design already exists.';
    const blank = sampleDesign();
    const entry: Entry = {
      doc: { version: 1, pages: [{ id: 'page-1', name: 'Page 1', children: [] }], nodes: {}, tokens: blank.tokens },
      undo: [],
      redo: [],
      revision: 0,
    };
    entries.set(k, entry);
    return emit(stateOf(k, entry));
  },
  async apply(
    projectId: string,
    file: string | null,
    expected: string,
    label: string,
    changes: Change[],
  ): Promise<DesignState> {
    const [k, entry] = entryOf(projectId, file);
    expectFile(k, expected);
    const doc = applyBrowser(entry.doc, changes);
    entry.undo.push({ doc: entry.doc, item: { author: 'you', label, at: Date.now(), undone: false } });
    entry.redo = [];
    entry.doc = doc;
    entry.revision += 1;
    return emit(stateOf(k, entry, { author: 'you', label, touched: touchedBy(changes) }));
  },
  async undo(projectId: string, file: string | null, expected: string): Promise<DesignState> {
    const [k, entry] = entryOf(projectId, file);
    expectFile(k, expected);
    const step = entry.undo.pop();
    if (!step) throw 'Nothing to undo.';
    entry.redo.push({ doc: entry.doc, item: step.item });
    entry.doc = step.doc;
    entry.revision += 1;
    return emit(stateOf(k, entry));
  },
  async redo(projectId: string, file: string | null, expected: string): Promise<DesignState> {
    const [k, entry] = entryOf(projectId, file);
    expectFile(k, expected);
    const step = entry.redo.pop();
    if (!step) throw 'Nothing to redo.';
    entry.undo.push({ doc: entry.doc, item: step.item });
    entry.doc = step.doc;
    entry.revision += 1;
    return emit(stateOf(k, entry));
  },
  async refresh(projectId: string, file: string | null): Promise<DesignState> {
    const [k, entry] = entryOf(projectId, file);
    return stateOf(k, entry);
  },
  async history(projectId: string, file: string | null): Promise<HistoryItem[]> {
    const [, entry] = entryOf(projectId, file);
    return [...entry.undo.map((s) => s.item), ...[...entry.redo].reverse().map((s) => ({ ...s.item, undone: true }))];
  },
  async repoTokens(): Promise<RepoTokens> {
    return { light: {}, dark: {}, files: [], classes: {} };
  },
  async code(): Promise<string> {
    return '// Code export runs in the desktop app.';
  },
  /** Every image is a 1x1 transparent PNG here; the sample design has none of its own. */
  async assetUrl(): Promise<string> {
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  },
  async openPath(file: string): Promise<CaptureSource> {
    for (const [k, entry] of entries) {
      if (`${BROWSER_ROOT}/${fileOf(k)}` === file) {
        return { state: stateOf(k, entry), repoTokens: await this.repoTokens() };
      }
    }
    throw "That design isn't open.";
  },
  captureDone(
    requestId: string,
    png: string | null,
    error: string | null,
    width: number | null,
    height: number | null,
  ) {
    captures.get(requestId)?.({ png, error, width, height });
    captures.delete(requestId);
  },
  async pickImage(): Promise<string | null> {
    throw 'Adding images works in the desktop app.';
  },
  async addAsset(): Promise<string> {
    throw 'Adding images works in the desktop app.';
  },
};

/**
 * Dev helpers for `pnpm dev:web`, put on `window.__avaDesign` by the browser backend only: an agent's batch (as another
 * author than the user, so the canvas shows presence) and a screenshot request (the answer is what the UI gave back).
 */
export const browserDesignDev = {
  /** Applies `changes` to the project's file as `author`, the way an agent's MCP batch lands. */
  simulateAgent(projectId: string, file: string | null, changes: Change[], author = 'Claude'): DesignState {
    const [k, entry] = entryOf(projectId, file);
    const label = `Drawn by ${author}`;
    entry.undo.push({ doc: entry.doc, item: { author, label, at: Date.now(), undone: false } });
    entry.redo = [];
    entry.doc = applyBrowser(entry.doc, changes);
    entry.revision += 1;
    return emit(stateOf(k, entry, { author, label, touched: touchedBy(changes) }));
  },
  /** Asks the UI for a screenshot of `node` in the project's file, as the backend does. */
  requestCapture(projectId: string, file: string | null, node: string): Promise<CaptureAnswer> {
    const [k] = entryOf(projectId, file);
    const requestId = `dev-${Math.random().toString(36).slice(2)}`;
    return new Promise((resolve) => {
      captures.set(requestId, resolve);
      for (const listener of captureListeners) listener({ requestId, file: `${BROWSER_ROOT}/${fileOf(k)}`, node });
    });
  },
};
