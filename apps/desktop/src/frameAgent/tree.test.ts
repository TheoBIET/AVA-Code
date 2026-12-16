import { describe, expect, it } from 'vitest';

import type { FiberLike, NodeLike } from './facts';
import { rootComponent, type TreeDeps, treeRows } from './tree';

type Node = NodeLike & { kids: Node[]; component: string | null; hidden: boolean; own: string };
type Spec = { c?: string; hidden?: boolean; text?: string; attrs?: Record<string, string> };

function el(tag: string, spec: Spec = {}, ...kids: Node[]): Node {
  const node: Node = {
    tagName: tag.toUpperCase(),
    id: '',
    classList: [],
    parentElement: null,
    children: kids,
    kids,
    getAttribute: (name) => spec.attrs?.[name] ?? null,
    textContent: (spec.text ?? '') + kids.map((k) => k.textContent).join(''),
    component: spec.c ?? null,
    hidden: spec.hidden ?? false,
    own: spec.text ?? '',
  };
  for (const kid of kids) kid.parentElement = node;
  return node;
}

const path = (node: NodeLike): string => {
  const up = node.parentElement;
  return up ? `${path(up)}/${node.tagName.toLowerCase()}${Array.from(up.children).indexOf(node)}` : 'body';
};
const deps: TreeDeps<Node> = {
  visible: (n) => !n.hidden,
  component: (n) => n.component,
  ownText: (n) => n.own !== '',
  path,
  childrenOf: (n) => n.kids,
};
const names = (body: Node, open: string[] = [], max?: number) =>
  treeRows(body, new Set(open), deps, max).rows.map((r) => `${'.'.repeat(r.depth)}${r.component ?? r.text ?? r.tag}`);

describe('treeRows', () => {
  const body = el(
    'body',
    {},
    el('script'),
    el(
      'div',
      {},
      el('header', { c: 'Navbar' }, el('a', { text: 'Home' }), el('a', { text: 'Teams' })),
      el('main', {}, el('div', {}, el('section', { c: 'NextMatch' }, el('h2', { text: 'Next match' })))),
      el('div', { hidden: true }, el('p', { text: 'Menu' })),
    ),
    el('nextjs-portal'),
  );

  it('lists what is on screen under the app’s root, closed', () => {
    expect(names(body)).toEqual(['Navbar', 'main']);
  });

  it('opens the rows asked for, through the bare wrappers', () => {
    expect(names(body, ['body/div1/main1', 'body/div1/main1/div0/section0'])).toEqual([
      'Navbar',
      'main',
      '.NextMatch',
      '..Next match',
    ]);
  });

  it('says which rows can open', () => {
    const { rows } = treeRows(body, new Set(['body/div1/header0']), deps);
    expect(rows.map((r) => [r.parent, r.open])).toEqual([
      [true, true],
      [false, false],
      [false, false],
      [true, false],
    ]);
  });

  it('an image is named by its alternative text, a drawing is one row', () => {
    const page = el('body', {}, el('img', { attrs: { alt: 'Logo' } }), el('svg', {}, el('path')));
    expect(treeRows(page, new Set(), deps).rows.map((r) => [r.text ?? r.tag, r.parent])).toEqual([
      ['Logo', false],
      ['svg', false],
    ]);
  });

  it('stops at the most rows it may tell', () => {
    const long = el('body', {}, ...Array.from({ length: 10 }, () => el('p', { text: 'x' })));
    expect(treeRows(long, new Set(), deps, 4)).toMatchObject({ cut: true, rows: { length: 4 } });
  });
});

describe('rootComponent', () => {
  function Page() {}
  function Card() {}
  function ThemeProvider() {}
  const link = (parent: FiberLike, ...children: FiberLike[]) => {
    parent.child = children[0] ?? null;
    children.forEach((c, i) => {
      c.return = parent;
      c.sibling = children[i + 1] ?? null;
    });
    return parent;
  };

  it('the outermost component an element is the whole of, carriers aside', () => {
    const div: FiberLike = { type: 'div' };
    const root = link({ type: 'main' }, link({ type: ThemeProvider }, link({ type: Page }, link({ type: Card }, div))));
    expect(root.child?.type).toBe(ThemeProvider);
    expect(rootComponent(div)).toBe('Page');
  });

  it('a name shortened by a build says nothing', () => {
    function _e() {}
    const ol: FiberLike = { type: 'ol' };
    link({ type: 'body' }, link({ type: _e }, ol));
    expect(rootComponent(ol)).toBeNull();
  });

  it('none for an element among others of its component', () => {
    const first: FiberLike = { type: 'p' };
    const second: FiberLike = { type: 'p' };
    link({ type: 'main' }, link({ type: Page }, first, second));
    expect(rootComponent(first)).toBeNull();
    expect(rootComponent(second)).toBeNull();
  });
});
