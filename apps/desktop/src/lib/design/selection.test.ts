import { describe, expect, it } from 'vitest';

import { chainOf, clickTarget, deeperTarget, hoverTarget, parentSelection, toggled } from './selection';
import type { Doc, Node } from './types';

/** A screen `s` holding a card `c` (title `t`, button `b` with label `l`) and a footer `f`; an empty screen `e`. */
function doc(): Doc {
  const n = (id: string, parent: string | null, children?: string[]): Node => ({
    id,
    type: children ? 'frame' : 'text',
    parent,
    ...(children ? { children } : {}),
  });
  return {
    version: 1,
    pages: [{ id: 'p', name: 'App', children: ['s', 'e'] }],
    nodes: {
      s: n('s', null, ['c', 'f']),
      c: n('c', 's', ['t', 'b']),
      t: n('t', 'c'),
      b: n('b', 'c', ['l']),
      l: n('l', 'b'),
      f: n('f', 's'),
      e: n('e', null, []),
    },
    tokens: { light: {}, dark: {} },
  };
}

describe('selection', () => {
  it('chainOf runs from the screen down to the node', () => {
    expect(chainOf(doc(), 'l')).toEqual(['s', 'c', 'b', 'l']);
    expect(chainOf(doc(), 's')).toEqual(['s']);
    expect(chainOf(doc(), 'missing')).toEqual([]);
  });

  it('chainOf stops on a loop', () => {
    const d = doc();
    d.nodes.s = { id: 's', type: 'frame', parent: 'l', children: ['c', 'f'] };
    const chain = chainOf(d, 'l');
    expect(chain.length).toBeLessThanOrEqual(4);
    expect(new Set(chain).size).toBe(chain.length);
  });

  it("a first click selects the screen's direct child", () => {
    expect(clickTarget(doc(), 'l', [])).toBe('c');
    expect(clickTarget(doc(), 'f', [])).toBe('f');
  });

  it('a click on a screen itself selects the screen', () => {
    expect(clickTarget(doc(), 's', [])).toBe('s');
  });

  it('a click within the selected container picks among its children', () => {
    // The title is selected: its parent, the card, is entered, so a click on the button's label gives the button.
    expect(clickTarget(doc(), 'l', ['t'])).toBe('b');
  });

  it('clicking again inside the selected node keeps it', () => {
    expect(clickTarget(doc(), 'l', ['c'])).toBe('c');
  });

  it('a click elsewhere on the screen goes back to its direct child', () => {
    expect(clickTarget(doc(), 'f', ['t'])).toBe('f');
  });

  it('a double-click goes one level deeper than the selection', () => {
    expect(deeperTarget(doc(), 'l', ['c'])).toBe('b');
    expect(deeperTarget(doc(), 'l', ['b'])).toBe('l');
    expect(deeperTarget(doc(), 'l', ['l'])).toBe('l');
    // Nothing of the chain selected: the click target.
    expect(deeperTarget(doc(), 'l', [])).toBe('c');
  });

  it('hover shows what a click would select, nothing on an empty screen area', () => {
    expect(hoverTarget(doc(), 'l', [], false)).toBe('c');
    expect(hoverTarget(doc(), 'l', [], true)).toBe('l');
    expect(hoverTarget(doc(), 's', [], false)).toBeNull();
    // A screen without children is the target itself.
    expect(hoverTarget(doc(), 'e', [], false)).toBe('e');
  });

  it('Esc selects the parents, and clears at a screen', () => {
    expect(parentSelection(doc(), ['l'])).toEqual(['b']);
    expect(parentSelection(doc(), ['t', 'b'])).toEqual(['c']);
    expect(parentSelection(doc(), ['c'])).toEqual(['s']);
    expect(parentSelection(doc(), ['s'])).toEqual([]);
    expect(parentSelection(doc(), [])).toEqual([]);
  });

  it('toggled adds or removes one id', () => {
    expect(toggled(['a', 'b'], 'b')).toEqual(['a']);
    expect(toggled(['a'], 'c')).toEqual(['a', 'c']);
  });
});
