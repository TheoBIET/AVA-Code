import { describe, expect, it } from 'vitest';

import { sampleDesign } from '../sampleData';
import { isStale, ownMaps, shareNodes } from './share';
import type { Doc, DesignState, Node } from './types';

const copy = (doc: Doc): Doc => structuredClone(doc);

/** The node `id` of `doc`; the test fails when it is missing. */
function nodeOf(doc: Doc, id: string): Node {
  const node = doc.nodes[id];
  if (!node) throw new Error(`No node ${id}`);
  return node;
}

/** The first two node ids of the sample. */
function twoIds(doc: Doc): [string, string] {
  const [a = '', b = ''] = Object.keys(doc.nodes);
  return [a, b];
}

describe('shareNodes', () => {
  it('takes the new document whole when there is no previous one', () => {
    const next = sampleDesign();
    expect(shareNodes(null, next)).toBe(next);
  });

  it('gives back the previous document when nothing changed', () => {
    const prev = sampleDesign();
    expect(shareNodes(prev, copy(prev))).toBe(prev);
  });

  it('keeps unchanged nodes and takes changed ones', () => {
    const prev = sampleDesign();
    const next = copy(prev);
    const [first, second] = twoIds(prev);
    next.nodes[first] = { ...nodeOf(next, first), name: 'Renamed' };
    const shared = shareNodes(prev, next);
    expect(shared).not.toBe(prev);
    expect(shared.nodes[first]).toBe(next.nodes[first]);
    expect(shared.nodes[first]?.name).toBe('Renamed');
    expect(shared.nodes[second]).toBe(prev.nodes[second]);
    expect(shared.tokens).toBe(prev.tokens);
    expect(shared.pages).toBe(prev.pages);
    expect(shared).toEqual(next);
  });

  it('drops removed nodes and takes added ones', () => {
    const prev = sampleDesign();
    const next = copy(prev);
    const [gone] = twoIds(prev);
    delete next.nodes[gone];
    next.nodes.added = { id: 'added', type: 'rect' };
    const shared = shareNodes(prev, next);
    expect(shared.nodes[gone]).toBeUndefined();
    expect(shared.nodes.added).toBe(next.nodes.added);
    expect(shared).toEqual(next);
  });

  it('takes new tokens when they changed and keeps the nodes', () => {
    const prev = sampleDesign();
    const next = copy(prev);
    next.tokens.light.primary = 'red';
    const shared = shareNodes(prev, next);
    expect(shared.tokens).toBe(next.tokens);
    const [any] = twoIds(prev);
    expect(shared.nodes[any]).toBe(prev.nodes[any]);
  });

  it('treats a reordered child list as a change', () => {
    const prev = sampleDesign();
    const next = copy(prev);
    const parent = Object.values(next.nodes).find((n) => (n.children?.length ?? 0) > 1);
    expect(parent).toBeDefined();
    if (!parent) return;
    parent.children = [...(parent.children ?? [])].reverse();
    expect(shareNodes(prev, next).nodes[parent.id]).toBe(next.nodes[parent.id]);
  });
});

const stateOf = (file: string, revision: number): DesignState => ({
  file,
  relative: 'design/app.design.json',
  revision,
  doc: sampleDesign(),
  broken: null,
  canUndo: false,
  canRedo: false,
  author: null,
  label: null,
  touched: [],
});

describe('isStale', () => {
  it('drops an older state of the file shown', () => {
    expect(isStale(stateOf('/a', 5), stateOf('/a', 4))).toBe(true);
  });

  it('keeps a newer or equal one, and any state of another file', () => {
    expect(isStale(stateOf('/a', 5), stateOf('/a', 6))).toBe(false);
    expect(isStale(stateOf('/a', 5), stateOf('/a', 5))).toBe(false);
    expect(isStale(stateOf('/a', 5), stateOf('/b', 0))).toBe(false);
    expect(isStale(null, stateOf('/a', 0))).toBe(false);
  });
});

describe('ownMaps', () => {
  it('makes the nodes and tokens blind to Object.prototype keys', () => {
    const doc = ownMaps(sampleDesign());
    expect(doc.nodes.constructor).toBeUndefined();
    expect(doc.tokens.light.toString).toBeUndefined();
    expect(doc.tokens.dark.constructor).toBeUndefined();
    expect(Object.keys(doc.nodes)).toEqual(Object.keys(sampleDesign().nodes));
  });

  it('keeps shareNodes’ new maps blind too', () => {
    const prev = ownMaps(sampleDesign());
    const next = copy(prev);
    const [a] = twoIds(next);
    nodeOf(next, a).name = 'Renamed';
    expect(shareNodes(prev, ownMaps(next)).nodes.constructor).toBeUndefined();
  });
});
