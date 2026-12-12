import { describe, expect, it } from 'vitest';

import {
  addedRoots,
  copyNodes,
  duplicate,
  insertNode,
  isLocked,
  moveInto,
  missing,
  newId,
  newScreen,
  pasteNodes,
  removeNodes,
  reorderBy,
  wrapInFrame,
} from './edits';
import type { Change, Doc, Node } from './types';

/**
 * A screen `s` (flex column) holding a rect `a`, a frame `b` with a text `bt`, a rect `c`, a locked frame `d` with a
 * text `dt`, and a plain frame `pl` that leaves its children where they are.
 */
function doc(): Doc {
  const node = (id: string, parent: string | null, extra: Partial<Node> = {}): Node => ({
    id,
    type: 'rect',
    parent,
    ...extra,
  });
  return {
    version: 1,
    pages: [{ id: 'p', name: 'App', children: ['s'] }],
    nodes: {
      s: node('s', null, {
        type: 'frame',
        x: 0,
        y: 0,
        width: 390,
        height: 844,
        layout: { mode: 'flex', direction: 'column' },
        children: ['a', 'b', 'c', 'd', 'pl'],
      }),
      a: node('a', 's', { width: 10, height: 10 }),
      b: node('b', 's', { type: 'frame', layout: { mode: 'flex', direction: 'row' }, children: ['bt'] }),
      bt: node('bt', 'b', { type: 'text', text: 'Hello' }),
      c: node('c', 's'),
      d: node('d', 's', { type: 'frame', locked: true, layout: { mode: 'flex' }, children: ['dt'] }),
      dt: node('dt', 'd', { type: 'text', text: 'Locked' }),
      pl: node('pl', 's', { type: 'frame', layout: { mode: 'none' }, children: [] }),
    },
    tokens: { light: {}, dark: {} },
  };
}

const HEX8 = /^[0-9a-f]{8}$/;

function adds(changes: Change[]) {
  return changes.flatMap((c) => (c.op === 'add' ? [c] : []));
}

describe('edits', () => {
  it('newId gives 8 lowercase hex characters, not already in the document', () => {
    const d = doc();
    for (let i = 0; i < 50; i++) {
      const id = newId(d);
      expect(id).toMatch(HEX8);
      expect(d.nodes[id]).toBeUndefined();
    }
  });

  it('newScreen adds an iPhone screen: a flex column frame of 390×844, placed by the backend', () => {
    const changes = newScreen(doc(), 'iphone');
    expect(changes).toHaveLength(1);
    const [add] = adds(changes);
    expect(add?.parent ?? null).toBeNull();
    expect(add?.node).toMatchObject({ type: 'frame', width: 390, height: 844 });
    expect(add?.node.layout).toMatchObject({ mode: 'flex', direction: 'column' });
    expect(add?.node.id).toMatch(HEX8);
    expect(add?.node.x).toBeUndefined();
    expect(add?.node.children ?? []).toEqual([]);
  });

  it('newScreen knows the other presets', () => {
    const size = (preset: 'android' | 'tablet' | 'desktop') => {
      const node = adds(newScreen(doc(), preset))[0]?.node;
      return [node?.width, node?.height];
    };
    expect(size('android')).toEqual([412, 915]);
    expect(size('tablet')).toEqual([834, 1194]);
    expect(size('desktop')).toEqual([1440, 900]);
  });

  it('insertNode appends a default frame to a flex frame', () => {
    const [add, ...rest] = insertNode(doc(), 'frame', { parent: 's' });
    expect(rest).toEqual([]);
    expect(add?.op).toBe('add');
    if (add?.op !== 'add') return;
    expect(add.parent).toBe('s');
    expect(add.index ?? null).toBeNull();
    expect(add.node).toMatchObject({
      type: 'frame',
      width: 200,
      height: 120,
      layout: { mode: 'flex', direction: 'column', gap: 8, padding: [16, 16, 16, 16] },
      fills: [{ color: 'var(--background)' }],
      strokes: [{ color: 'var(--border)', width: 1, align: 'inside' }],
      radius: [8, 8, 8, 8],
    });
    expect(add.node.x).toBeUndefined();
    expect(add.node.absolute).toBeUndefined();
  });

  it('insertNode puts a text on the canvas where it was clicked', () => {
    const [add] = adds(insertNode(doc(), 'text', { parent: null, x: 12, y: 34 }));
    expect(add?.parent ?? null).toBeNull();
    expect(add?.node).toMatchObject({
      type: 'text',
      text: 'Text',
      x: 12,
      y: 34,
      font: { family: 'var(--font-sans)', size: 16, weight: 400 },
      fills: [{ color: 'var(--foreground)' }],
      sizing: { h: 'hug', v: 'hug' },
    });
  });

  it('insertNode places a node absolutely in a frame without layout, and takes extra props', () => {
    const [add] = adds(insertNode(doc(), 'rect', { parent: 'pl', x: 5, y: 6 }, { width: 30, height: 40 }));
    expect(add?.parent).toBe('pl');
    expect(add?.node).toMatchObject({ type: 'rect', absolute: true, x: 5, y: 6, width: 30, height: 40 });
    expect(add?.node.fills).toEqual([{ color: 'var(--muted)' }]);
  });

  it('insertNode defaults for ellipse, icon and image', () => {
    const d = doc();
    expect(adds(insertNode(d, 'ellipse', { parent: 's' }))[0]?.node).toMatchObject({ width: 80, height: 80 });
    expect(adds(insertNode(d, 'icon', { parent: 's' }))[0]?.node).toMatchObject({
      icon: 'star',
      width: 24,
      height: 24,
      fills: [{ color: 'var(--foreground)' }],
    });
    expect(adds(insertNode(d, 'image', { parent: 's' }, { src: 'design/assets/x.png' }))[0]?.node).toMatchObject({
      width: 240,
      height: 160,
      fit: 'cover',
      src: 'design/assets/x.png',
    });
  });

  it("wrapInFrame puts a flex column frame at the first node's index and moves the nodes into it", () => {
    const changes = wrapInFrame(doc(), ['b', 'c']);
    const [add, ...moves] = changes;
    expect(add?.op).toBe('add');
    if (add?.op !== 'add') return;
    expect(add.parent).toBe('s');
    expect(add.index).toBe(1);
    expect(add.node.layout).toMatchObject({ mode: 'flex', direction: 'column' });
    expect(moves).toEqual([
      { op: 'move', id: 'b', parent: add.node.id, index: 0 },
      { op: 'move', id: 'c', parent: add.node.id, index: 1 },
    ]);
  });

  it('wrapInFrame keeps the document order whatever the selection order', () => {
    const changes = wrapInFrame(doc(), ['c', 'a']);
    expect(changes[0]?.op === 'add' && changes[0].index).toBe(0);
    expect(changes.slice(1).map((c) => (c.op === 'move' ? c.id : null))).toEqual(['a', 'c']);
  });

  it('pasteNodes gives fresh ids and keeps the structure', () => {
    const d = doc();
    const clip = copyNodes(d, ['b']);
    expect(clip).not.toBeNull();
    if (!clip) return;
    const changes = pasteNodes(d, clip, { parent: 's' });
    const [frame, text] = adds(changes);
    expect(changes).toHaveLength(2);
    expect(frame?.node.id).toMatch(HEX8);
    expect(frame?.node.id).not.toBe('b');
    expect(frame?.parent).toBe('s');
    expect(frame?.node.type).toBe('frame');
    expect(frame?.node.children ?? []).toEqual([]);
    expect(text?.parent).toBe(frame?.node.id);
    expect(text?.node).toMatchObject({ type: 'text', text: 'Hello' });
    expect(text?.node.id).not.toBe('bt');
    expect(d.nodes[text?.node.id ?? 'bt']).toBeUndefined();
    expect(addedRoots(changes)).toEqual([frame?.node.id]);
  });

  it('pasteNodes twice gives different ids each time', () => {
    const d = doc();
    const clip = copyNodes(d, ['a']);
    if (!clip) throw new Error('no clip');
    const one = adds(pasteNodes(d, clip, { parent: 's' }))[0]?.node.id;
    const two = adds(pasteNodes(d, clip, { parent: 's' }))[0]?.node.id;
    expect(one).not.toBe(two);
  });

  it('pasteNodes on the canvas offsets screens by 40', () => {
    const d = doc();
    const clip = copyNodes(d, ['s']);
    if (!clip) throw new Error('no clip');
    const changes = pasteNodes(d, clip, { parent: null });
    const [screen] = adds(changes);
    expect(screen?.parent ?? null).toBeNull();
    expect(screen?.node).toMatchObject({ x: 40, y: 40 });
    // The screen and all 7 nodes inside it.
    expect(adds(changes)).toHaveLength(8);
  });

  it('copyNodes keeps only the topmost of nested picks', () => {
    const clip = copyNodes(doc(), ['bt', 'b']);
    expect(clip?.roots).toEqual(['b']);
    expect(Object.keys(clip?.nodes ?? {}).sort()).toEqual(['b', 'bt']);
  });

  it('duplicate puts the copy right after the original', () => {
    const [add] = adds(duplicate(doc(), ['a']));
    expect(add?.parent).toBe('s');
    expect(add?.index).toBe(1);
    expect(add?.node).toMatchObject({ type: 'rect', width: 10 });
  });

  it('removeNodes skips nodes inside another removed one', () => {
    expect(removeNodes(doc(), ['b', 'bt', 'a'])).toEqual([
      { op: 'remove', id: 'b' },
      { op: 'remove', id: 'a' },
    ]);
  });

  it('moveInto counts the slot among the siblings before the move', () => {
    // Slot 3 is between c and d: a lands after c, at index 2 once it has left.
    expect(moveInto(doc(), ['a'], 's', 3)).toEqual([{ op: 'move', id: 'a', parent: 's', index: 2 }]);
    expect(moveInto(doc(), ['bt'], 's', 1)).toEqual([{ op: 'move', id: 'bt', parent: 's', index: 1 }]);
    expect(moveInto(doc(), ['c', 'a'], 's', 5)).toEqual([
      { op: 'move', id: 'a', parent: 's', index: 4 },
      { op: 'move', id: 'c', parent: 's', index: 4 },
    ]);
  });

  it('moveInto gives nothing when the nodes would land where they are', () => {
    expect(moveInto(doc(), ['b'], 's', 1)).toEqual([]);
    expect(moveInto(doc(), ['b'], 's', 2)).toEqual([]);
    expect(moveInto(doc(), ['b', 'c'], 's', 1)).toEqual([]);
  });

  it('moveInto a flex frame takes an absolute node back into the flow', () => {
    const d = doc();
    d.nodes.a = { ...d.nodes.a, id: 'a', type: 'rect', absolute: true };
    expect(moveInto(d, ['a'], 'b', 1)).toEqual([
      { op: 'move', id: 'a', parent: 'b', index: 1 },
      { op: 'set', id: 'a', attr: 'absolute', value: null },
    ]);
  });

  it('reorderBy steps a flex child among its siblings', () => {
    expect(reorderBy(doc(), 'b', -1)).toEqual([{ op: 'move', id: 'b', parent: 's', index: 0 }]);
    expect(reorderBy(doc(), 'b', 1)).toEqual([{ op: 'move', id: 'b', parent: 's', index: 2 }]);
    expect(reorderBy(doc(), 'a', -1)).toEqual([]);
    expect(reorderBy(doc(), 'pl', 1)).toEqual([]);
  });

  it('isLocked counts locked ancestors', () => {
    const d = doc();
    expect(isLocked(d, 'd')).toBe(true);
    expect(isLocked(d, 'dt')).toBe(true);
    expect(isLocked(d, 'a')).toBe(false);
  });

  it('missing says when a layer a drag holds is gone from the document', () => {
    const d = doc();
    expect(missing(d, ['a', 'b', null])).toBe(false);
    expect(missing(d, ['a', 'gone'])).toBe(true);
    expect(missing(d, [undefined])).toBe(false);
  });
});
