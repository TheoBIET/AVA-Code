import type { Doc, Node } from './types';

/** Whether two plain JSON values are equal; the backend writes keys in a stable order. */
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * `next` with every node, the tokens and the pages that did not change taken from `prev`, so the canvas's memoized
 * `NodeView`s skip what a batch left alone (documents arrive whole after every batch). `prev` itself when nothing
 * changed at all.
 */
export function shareNodes(prev: Doc | null, next: Doc): Doc {
  if (!prev) return next;
  const nodes: Record<string, Node> = {};
  let unchanged = Object.keys(prev.nodes).length === Object.keys(next.nodes).length;
  for (const [id, node] of Object.entries(next.nodes)) {
    const old = prev.nodes[id];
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
