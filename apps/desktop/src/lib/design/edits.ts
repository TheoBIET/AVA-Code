/*
 * The edits made by hand on the canvas, as batches of `Change`s for the backend (see `src-tauri/src/design/change.rs`
 * for their rules: an `add` takes a node without children, parents before children; a `move` detaches the node before
 * inserting it at `index`; a screen added without `x`/`y` is placed right of the others). Pure: nothing here touches
 * the document, it only says what to change.
 */
import { chainOf } from './selection';
import type { Change, Doc, Node, NodeType } from './types';

/** What an insert tool draws. */
export type InsertKind = NodeType;

/** Where a node goes: under the frame `parent` (at `index`, appended without one) or on the canvas when null. */
export type Place = { parent: string | null; index?: number; x?: number; y?: number };

/** The screens a new screen can start from. */
export type Preset = 'iphone' | 'android' | 'tablet' | 'desktop';

export const PRESETS: Record<Preset, { label: string; width: number; height: number }> = {
  iphone: { label: 'iPhone', width: 390, height: 844 },
  android: { label: 'Android', width: 412, height: 915 },
  tablet: { label: 'Tablet', width: 834, height: 1194 },
  desktop: { label: 'Desktop', width: 1440, height: 900 },
};

/** The label of a batch that adds a screen: the canvas brings such a screen into view. */
export const NEW_SCREEN = 'New screen';

/** A deep copy of some subtrees, for the design clipboard: every node they hold, and the tops of the subtrees. */
export type Clip = { nodes: Record<string, Node>; roots: string[] };

/** How far a pasted or duplicated screen lands from its original. */
const OFFSET = 40;
/** The deepest nesting copied; a corrupt design that loops stops here. */
const MAX_DEPTH = 64;

/** A fresh id: 8 lowercase hex characters, used neither in the document nor in `taken` (which receives it). */
export function newId(doc: Doc, taken: Set<string> = new Set()): string {
  let id = '';
  do {
    const bytes = crypto.getRandomValues(new Uint8Array(4));
    id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } while (doc.nodes[id] || taken.has(id));
  taken.add(id);
  return id;
}

/** Whether a node is a frame that lays its children out with flexbox. */
export function isFlex(node: Node | undefined): boolean {
  return !!node && node.type === 'frame' && !!node.layout && (node.layout.mode ?? 'flex') === 'flex';
}

/** Whether the node's place comes from its parent's flex flow (so dragging it reorders) rather than its `x`/`y`. */
export function flowsIn(doc: Doc, id: string): boolean {
  const node = doc.nodes[id];
  return !!node?.parent && !node.absolute && isFlex(doc.nodes[node.parent]);
}

/**
 * Whether any of the named layers (null and undefined name none) is gone from the document: an agent removed what a
 * drag holds while it lasted.
 */
export function missing(doc: Doc, ids: (string | null | undefined)[]): boolean {
  return ids.some((id) => !!id && !doc.nodes[id]);
}

/** Whether the node or one of its ancestors is locked: it can be selected, not changed. */
export function isLocked(doc: Doc, id: string): boolean {
  return chainOf(doc, id).some((a) => doc.nodes[a]?.locked);
}

/** The ids that exist and are not inside another of them, in the order given. */
export function topMost(doc: Doc, ids: string[]): string[] {
  const picked = new Set(ids);
  const out: string[] = [];
  for (const id of ids) {
    if (!doc.nodes[id] || out.includes(id)) continue;
    if (
      chainOf(doc, id)
        .slice(0, -1)
        .some((a) => picked.has(a))
    )
      continue;
    out.push(id);
  }
  return out;
}

/** Every node's position in a walk of the pages, depth first: the order the layers panel shows. */
function documentOrder(doc: Doc): Map<string, number> {
  const order = new Map<string, number>();
  const visit = (id: string, depth: number) => {
    if (order.has(id) || depth > MAX_DEPTH) return;
    order.set(id, order.size);
    for (const child of doc.nodes[id]?.children ?? []) visit(child, depth + 1);
  };
  for (const page of doc.pages) for (const id of page.children) visit(id, 0);
  return order;
}

const inDocumentOrder = (doc: Doc, ids: string[]) => {
  const order = documentOrder(doc);
  return [...ids].sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
};

/** The list a node sits in: its parent's children, or the page holding it. */
function siblingsOf(doc: Doc, id: string): string[] {
  const parent = doc.nodes[id]?.parent;
  if (parent) return doc.nodes[parent]?.children ?? [];
  return doc.pages.find((p) => p.children.includes(id))?.children ?? [];
}

const pageOf = (doc: Doc, id: string) => doc.pages.find((p) => p.children.includes(id))?.id;

/** A new node of each kind, before its id and place. */
function defaults(kind: InsertKind): Omit<Node, 'id'> {
  const fill = (name: string) => [{ color: `var(--${name})` }];
  switch (kind) {
    case 'frame':
      return {
        type: 'frame',
        name: 'Frame',
        width: 200,
        height: 120,
        layout: { mode: 'flex', direction: 'column', gap: 8, padding: [16, 16, 16, 16] },
        fills: fill('background'),
        strokes: [{ color: 'var(--border)', width: 1, align: 'inside' }],
        radius: [8, 8, 8, 8],
      };
    case 'rect':
      return { type: 'rect', name: 'Rectangle', width: 120, height: 80, fills: fill('muted') };
    case 'ellipse':
      return { type: 'ellipse', name: 'Ellipse', width: 80, height: 80, fills: fill('muted') };
    case 'text':
      return {
        type: 'text',
        name: 'Text',
        text: 'Text',
        font: { family: 'var(--font-sans)', size: 16, weight: 400 },
        fills: fill('foreground'),
        sizing: { h: 'hug', v: 'hug' },
      };
    case 'icon':
      return { type: 'icon', name: 'Icon', icon: 'star', width: 24, height: 24, fills: fill('foreground') };
    case 'image':
      return { type: 'image', name: 'Image', width: 240, height: 160, fit: 'cover' };
  }
}

const addChange = (node: Node, parent: string | null, index?: number, page?: string): Change => ({
  op: 'add',
  node,
  parent,
  ...(index === undefined ? {} : { index }),
  ...(page === undefined ? {} : { page }),
});

/**
 * Adds a node of `kind` at `at`, with `props` over the defaults. In a flex frame it joins the flow; in a frame without
 * layout it is placed absolutely at `x`/`y` (relative to the frame); on the canvas at `x`/`y`, or where the backend
 * puts a new screen without them.
 */
export function insertNode(doc: Doc, kind: InsertKind, at: Place, props: Partial<Node> = {}): Change[] {
  const node: Node = { ...defaults(kind), ...props, id: newId(doc) };
  const parent = at.parent ? doc.nodes[at.parent] : undefined;
  if (!at.parent) {
    if (at.x !== undefined) node.x = at.x;
    if (at.y !== undefined) node.y = at.y;
  } else if (!isFlex(parent)) {
    node.absolute = true;
    node.x = at.x ?? 0;
    node.y = at.y ?? 0;
  }
  return [addChange(node, at.parent, at.index)];
}

/** A new empty screen of a preset's size, a flex column, placed right of the others by the backend. */
export function newScreen(doc: Doc, preset: Preset): Change[] {
  const { label, width, height } = PRESETS[preset];
  return [
    addChange(
      {
        id: newId(doc),
        type: 'frame',
        name: label,
        width,
        height,
        fills: [{ color: 'var(--background)' }],
        layout: { mode: 'flex', direction: 'column' },
      },
      null,
    ),
  ];
}

/**
 * The adds that rebuild the subtree of `root` (from `source`) with fresh ids under `parent`, parents first. `adjust`
 * changes the copy of the root (its position, say).
 */
function rebuild(
  doc: Doc,
  source: Record<string, Node>,
  root: string,
  place: { parent: string | null; index?: number; page?: string },
  taken: Set<string>,
  adjust: (node: Node) => void = () => {},
): Change[] {
  const out: Change[] = [];
  const visit = (id: string, parent: string | null, index: number | undefined, depth: number) => {
    const original = source[id];
    if (!original || depth > MAX_DEPTH) return;
    const node = structuredClone(original);
    delete node.children;
    delete node.parent;
    node.id = newId(doc, taken);
    if (depth === 0) adjust(node);
    out.push(addChange(node, parent, index, depth === 0 ? place.page : undefined));
    for (const child of original.children ?? []) visit(child, node.id, undefined, depth + 1);
  };
  visit(root, place.parent, place.index, 0);
  return out;
}

/** A deep copy of the selected subtrees (the topmost of nested picks); null when nothing exists. */
export function copyNodes(doc: Doc, ids: string[]): Clip | null {
  const roots = topMost(doc, ids);
  if (roots.length === 0) return null;
  const nodes: Record<string, Node> = {};
  const visit = (id: string, depth: number) => {
    const node = doc.nodes[id];
    if (!node || nodes[id] || depth > MAX_DEPTH) return;
    nodes[id] = structuredClone(node);
    for (const child of node.children ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return { nodes, roots };
}

/**
 * Pastes a clip with fresh ids: into the frame `target.parent` (at `index`, appended without one), or onto the canvas
 * when it is null, 40 px down and right of where the copies were.
 */
export function pasteNodes(doc: Doc, clip: Clip, target: { parent: string | null; index?: number }): Change[] {
  const taken = new Set<string>();
  return clip.roots.flatMap((root, i) =>
    rebuild(
      doc,
      clip.nodes,
      root,
      { parent: target.parent, index: target.index === undefined ? undefined : target.index + i },
      taken,
      (node) => {
        if (target.parent) return;
        delete node.absolute;
        if (node.x !== undefined) node.x += OFFSET;
        if (node.y !== undefined) node.y += OFFSET;
      },
    ),
  );
}

/** Copies of the selected subtrees, each right after its original; screens land 40 px down and right. */
export function duplicate(doc: Doc, ids: string[]): Change[] {
  const taken = new Set<string>();
  // The lists as the batch leaves them, so a second copy in the same list counts the first.
  const lists = new Map<string, string[]>();
  return topMost(doc, ids).flatMap((id) => {
    const node = doc.nodes[id];
    if (!node) return [];
    const parent = node.parent ?? null;
    const page = parent ? undefined : pageOf(doc, id);
    const key = parent ?? `page:${page ?? ''}`;
    const list = lists.get(key) ?? [...siblingsOf(doc, id)];
    lists.set(key, list);
    const index = list.indexOf(id) + 1;
    const changes = rebuild(doc, doc.nodes, id, { parent, index, page }, taken, (copy) => {
      if (parent) return;
      copy.x = (copy.x ?? 0) + OFFSET;
      copy.y = (copy.y ?? 0) + OFFSET;
    });
    const first = changes[0];
    if (first?.op === 'add') list.splice(index, 0, first.node.id);
    return changes;
  });
}

/**
 * Wraps the selected nodes that share the first one's parent in a new flex column frame, put where the first of them
 * (in document order) was. Screens and absolute nodes give the frame their top left corner.
 */
export function wrapInFrame(doc: Doc, ids: string[]): Change[] {
  const roots = topMost(doc, ids);
  const first = roots[0] ? doc.nodes[roots[0]] : undefined;
  if (!first || !roots[0]) return [];
  const parentId = first.parent ?? null;
  const siblings = siblingsOf(doc, roots[0]);
  const members = siblings.filter((id) => roots.includes(id));
  const index = siblings.indexOf(members[0] ?? '');
  if (members.length === 0 || index < 0) return [];
  const parent = parentId ? doc.nodes[parentId] : undefined;
  const frame: Node = {
    id: newId(doc),
    type: 'frame',
    name: 'Frame',
    sizing: { h: 'hug', v: 'hug' },
    layout: { mode: 'flex', direction: 'column', gap: parent?.layout?.gap ?? 0 },
  };
  const free = members.map((id) => doc.nodes[id]).filter((n) => n && (!n.parent || n.absolute));
  if (free.length > 0) {
    frame.x = Math.min(...free.map((n) => n?.x ?? 0));
    frame.y = Math.min(...free.map((n) => n?.y ?? 0));
    if (parentId && !isFlex(parent)) frame.absolute = true;
    else if (parentId && free.length === members.length) frame.absolute = true;
  }
  const changes: Change[] = [addChange(frame, parentId, index, parentId ? undefined : pageOf(doc, roots[0]))];
  members.forEach((id, i) => {
    changes.push({ op: 'move', id, parent: frame.id, index: i });
    if (doc.nodes[id]?.absolute) changes.push({ op: 'set', id, attr: 'absolute', value: null });
  });
  return changes;
}

/** Removes the selected nodes, skipping those inside another removed one (the backend would refuse them as gone). */
export function removeNodes(doc: Doc, ids: string[]): Change[] {
  return topMost(doc, ids).map((id) => ({ op: 'remove', id }));
}

/**
 * Moves nodes into the frame `parent` at `slot`, a place among its children as they are before the move (what
 * `reorderIndex` gives), keeping their document order. Into a flex frame, absolute nodes join the flow.
 */
export function moveInto(doc: Doc, ids: string[], parent: string, slot: number): Change[] {
  const target = doc.nodes[parent];
  if (target?.type !== 'frame') return [];
  const moving = inDocumentOrder(doc, topMost(doc, ids));
  // Never into one of the moved nodes or something inside them.
  if (chainOf(doc, parent).some((a) => moving.includes(a))) return [];
  const original = target.children ?? [];
  const anchor = original.slice(slot).find((id) => !moving.includes(id)) ?? null;
  const list = [...original];
  const changes: Change[] = [];
  for (const id of moving) {
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    const index = anchor === null ? list.length : list.indexOf(anchor);
    list.splice(index, 0, id);
    changes.push({ op: 'move', id, parent, index });
    if (doc.nodes[id]?.absolute && isFlex(target)) changes.push({ op: 'set', id, attr: 'absolute', value: null });
  }
  // Dropped back where they were: nothing to do.
  const stayed = list.length === original.length && list.every((id, i) => id === original[i]);
  if (stayed && changes.every((c) => c.op === 'move')) return [];
  return changes;
}

/**
 * Puts a node at `x`/`y` in `parent`: absolutely in a frame, or on the canvas when `parent` is null (a node dragged
 * out of a frame becomes a screen there).
 */
export function placeAt(doc: Doc, id: string, parent: string | null, x: number, y: number): Change[] {
  const node = doc.nodes[id];
  if (!node) return [];
  const changes: Change[] = [];
  if ((node.parent ?? null) !== parent) changes.push({ op: 'move', id, parent });
  if (parent && !node.absolute) changes.push({ op: 'set', id, attr: 'absolute', value: true });
  if (!parent && node.absolute) changes.push({ op: 'set', id, attr: 'absolute', value: null });
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (node.x !== rx || changes.length > 0) changes.push({ op: 'set', id, attr: 'x', value: rx });
  if (node.y !== ry || changes.length > 0) changes.push({ op: 'set', id, attr: 'y', value: ry });
  return changes;
}

/** Steps a flex child `step` places among its siblings (−1 earlier, +1 later); nothing at either end. */
export function reorderBy(doc: Doc, id: string, step: number): Change[] {
  const node = doc.nodes[id];
  if (!node?.parent || !flowsIn(doc, id)) return [];
  const siblings = doc.nodes[node.parent]?.children ?? [];
  const index = siblings.indexOf(id) + step;
  if (index < 0 || index >= siblings.length || step === 0) return [];
  return [{ op: 'move', id, parent: node.parent, index }];
}

/** The ids a batch adds at the top of what it builds: the nodes to select after a paste, say. */
export function addedRoots(changes: Change[]): string[] {
  const added = new Set(changes.flatMap((c) => (c.op === 'add' ? [c.node.id] : [])));
  return changes.flatMap((c) => (c.op === 'add' && !(c.parent && added.has(c.parent)) ? [c.node.id] : []));
}
