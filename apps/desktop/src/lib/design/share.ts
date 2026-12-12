import type { DesignState, Doc, Node } from './types';

/** Whether two plain JSON values are equal; the backend writes keys in a stable order. */
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** A copy of `map` without a prototype: a lookup by any name finds only what the map holds. */
function blind<T>(map: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = Object.create(null);
  return Object.assign(out, map);
}

/**
 * The document with its nodes and tokens in maps without a prototype, so a node id or a token named `constructor`
 * never reads `Object.prototype`'s function (the canvas looks nodes up by ids it is handed). For a document arriving
 * from the backend.
 */
export function ownMaps(doc: Doc): Doc {
  return { ...doc, nodes: blind(doc.nodes), tokens: { light: blind(doc.tokens.light), dark: blind(doc.tokens.dark) } };
}

/**
 * Whether `next` is a late state of the file `shown` is of, older than it: a slow answer that arrives after a newer
 * event. Revisions only grow for a file (`docs.rs`), undo and a file made again included.
 */
export function isStale(shown: DesignState | null, next: DesignState): boolean {
  return shown !== null && shown.file === next.file && next.revision < shown.revision;
}

/**
 * `next` with every node, the tokens and the pages that did not change taken from `prev`, so the canvas's memoized
 * `NodeView`s skip what a batch left alone (documents arrive whole after every batch). `prev` itself when nothing
 * changed at all.
 */
export function shareNodes(prev: Doc | null, next: Doc): Doc {
  if (!prev) return next;
  const nodes = blind<Node>({});
  let unchanged = Object.keys(prev.nodes).length === Object.keys(next.nodes).length;
  for (const [id, node] of Object.entries(next.nodes)) {
    const old = Object.hasOwn(prev.nodes, id) ? prev.nodes[id] : undefined;
    if (old && same(old, node)) nodes[id] = old;
    else {
      nodes[id] = node;
      unchanged = false;
    }
  }
  const tokens = same(prev.tokens, next.tokens) ? prev.tokens : next.tokens;
  const pages = same(prev.pages, next.pages) ? prev.pages : next.pages;
  const themeFiles = same(prev.themeFiles, next.themeFiles) ? prev.themeFiles : next.themeFiles;
  if (
    unchanged &&
    tokens === prev.tokens &&
    pages === prev.pages &&
    themeFiles === prev.themeFiles &&
    prev.version === next.version
  )
    return prev;
  return { ...next, nodes, tokens, pages, ...(themeFiles === undefined ? {} : { themeFiles }) };
}
