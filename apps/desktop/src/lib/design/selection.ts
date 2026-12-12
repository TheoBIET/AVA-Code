/*
 * What a click on the canvas selects, Figma's way: a first click on a screen's content takes the screen's direct
 * child; the containers of what is selected count as entered, so a click inside one picks among its children;
 * a double-click goes one level deeper, ⌘-click straight to the node under the pointer, Esc back up. Pure.
 */
import type { Doc } from './types';

/** The ids the canvas has selected, in the order they were picked. */
export type Selection = string[];

/** The deepest nesting followed; a corrupt design that loops stops here. */
const MAX_DEPTH = 64;

/** The node's ancestors and the node, from its screen (the top-level node) down; empty when it does not exist. */
export function chainOf(doc: Doc, id: string): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let at: string | null | undefined = id;
  while (at && doc.nodes[at] && !seen.has(at) && chain.length <= MAX_DEPTH) {
    seen.add(at);
    chain.push(at);
    at = doc.nodes[at]?.parent;
  }
  return chain.reverse();
}

/** Every ancestor of the selected nodes: the containers the user has entered. */
function entered(doc: Doc, selection: Selection): Set<string> {
  const out = new Set<string>();
  for (const id of selection) for (const a of chainOf(doc, id).slice(0, -1)) out.add(a);
  return out;
}

/** What a click on node `hit` selects, given what is selected now. */
export function clickTarget(doc: Doc, hit: string, selection: Selection): string {
  const chain = chainOf(doc, hit);
  if (chain.length <= 1) return hit;
  const open = entered(doc, selection);
  // The screen is always entered; below it, the first node of the chain the user has not entered.
  for (const [i, id] of chain.entries()) {
    if (i > 0 && (i === chain.length - 1 || !open.has(id))) return id;
  }
  return hit;
}

/** What a double-click on node `hit` selects: one level below the deepest selected node it is in. */
export function deeperTarget(doc: Doc, hit: string, selection: Selection): string {
  const chain = chainOf(doc, hit);
  const picked = new Set(selection);
  for (let i = chain.length - 1; i >= 0; i--) {
    const id = chain[i];
    if (id !== undefined && picked.has(id)) return chain[i + 1] ?? id;
  }
  return clickTarget(doc, hit, selection);
}

/**
 * What hovering node `hit` outlines: what a click would select (the node itself with ⌘), nothing on a screen's empty
 * area when the screen has children (a drag there draws a marquee).
 */
export function hoverTarget(doc: Doc, hit: string, selection: Selection, deep: boolean): string | null {
  if (deep) return hit;
  const node = doc.nodes[hit];
  if (node && !node.parent && (node.children?.length ?? 0) > 0) return null;
  return clickTarget(doc, hit, selection);
}

/** Esc: the parents of the selected nodes, each once; nothing when they are screens. */
export function parentSelection(doc: Doc, selection: Selection): Selection {
  const out: string[] = [];
  for (const id of selection) {
    const parent = doc.nodes[id]?.parent;
    if (parent && doc.nodes[parent] && !out.includes(parent)) out.push(parent);
  }
  return out;
}

/** The selection with `id` added, or taken out when it was in it. */
export function toggled(selection: Selection, id: string): Selection {
  return selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id];
}
