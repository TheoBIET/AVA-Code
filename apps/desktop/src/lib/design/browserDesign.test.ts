import { beforeEach, describe, expect, it } from 'vitest';

import { SAMPLE_DESIGN_FILE, SAMPLE_DESIGN_PROJECT, sampleDesign } from '../sampleData';
import { applyBrowser, browserDesign, resetBrowserDesign } from './browserDesign';
import { DESIGN_MOVED, type Node } from './types';

const P = SAMPLE_DESIGN_PROJECT;
const label: Node = { id: 'extra', type: 'text', text: 'Hi', name: 'Extra' };

beforeEach(() => resetBrowserDesign());

describe('browserDesign', () => {
  it('add then undo gives back the sample', async () => {
    const before = await browserDesign.open(P, null);
    const after = await browserDesign.apply(P, null, before.file, 'Add', [{ op: 'add', node: label, parent: 'cart' }]);
    expect(after.doc.nodes.extra?.parent).toBe('cart');
    expect(after.doc.nodes.cart?.children).toContain('extra');
    expect(after.canUndo).toBe(true);
    const undone = await browserDesign.undo(P, null, before.file);
    expect(undone.doc).toEqual(before.doc);
    expect(undone.canRedo).toBe(true);
    const redone = await browserDesign.redo(P, null, before.file);
    expect(redone.doc.nodes.extra).toBeDefined();
    const history = await browserDesign.history(P, null);
    expect(history).toEqual([expect.objectContaining({ author: 'you', label: 'Add', undone: false })]);
  });

  it('refuses a hand edit meant for another copy', async () => {
    const shown = await browserDesign.path(null);
    await expect(browserDesign.apply(P, null, '/elsewhere/design/app.design.json', 'Add', [])).rejects.toBe(
      DESIGN_MOVED,
    );
    await expect(browserDesign.undo(P, null, '')).rejects.toBe(DESIGN_MOVED);
    expect((await browserDesign.open(P, null)).file).toBe(shown);
  });

  it('set changes one attribute', () => {
    const doc = applyBrowser(sampleDesign(), [{ op: 'set', id: 'cart-header-title', attr: 'text', value: 'Basket' }]);
    expect(doc.nodes['cart-header-title']?.text).toBe('Basket');
    expect(doc.nodes['cart-header-title']?.font).toEqual(sampleDesign().nodes['cart-header-title']?.font);
    const cleared = applyBrowser(doc, [{ op: 'set', id: 'cart-header-title', attr: 'name', value: null }]);
    expect(cleared.nodes['cart-header-title']?.name).toBeUndefined();
    expect(() => applyBrowser(doc, [{ op: 'set', id: 'nope', attr: 'x', value: 1 }])).toThrow();
  });

  it('move reorders in a frame', () => {
    const doc = applyBrowser(sampleDesign(), [{ op: 'move', id: 'cart-3', parent: 'cart', index: 0 }]);
    expect(doc.nodes.cart?.children?.slice(0, 2)).toEqual(['cart-3', 'cart-header']);
    expect(doc.nodes['cart-3']?.parent).toBe('cart');
  });

  it('places a new screen right of the rightmost one and removes subtrees', () => {
    const screen: Node = { id: 's4', type: 'frame', width: 390, height: 844 };
    let doc = applyBrowser(sampleDesign(), [{ op: 'add', node: screen }]);
    expect(doc.nodes.s4?.x).toBe(940 + 390 + 80);
    expect(doc.nodes.s4?.y).toBe(0);
    doc = applyBrowser(doc, [{ op: 'remove', id: 'cart' }]);
    expect(doc.nodes['cart-header']).toBeUndefined();
    expect(doc.pages[0]?.children).not.toContain('cart');
  });

  it('sets and removes tokens', () => {
    let doc = applyBrowser(sampleDesign(), [{ op: 'setToken', mode: 'light', name: 'primary', value: 'red' }]);
    expect(doc.tokens.light.primary).toBe('red');
    doc = applyBrowser(doc, [{ op: 'setToken', mode: 'light', name: 'primary', value: null }]);
    expect(doc.tokens.light.primary).toBeUndefined();
  });

  it('lists the sample file, creates others and reports a missing design', async () => {
    expect(await browserDesign.files(P)).toEqual([{ relative: SAMPLE_DESIGN_FILE, screens: 3 }]);
    await expect(browserDesign.open('sample-other', null)).rejects.toBe('No design yet');
    const created = await browserDesign.create('sample-other', 'My Flow');
    expect(created.relative).toBe('design/my-flow.design.json');
  });
});
