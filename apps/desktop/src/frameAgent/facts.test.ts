import { describe, expect, it, test } from 'vitest';

import { parseFrameMessage } from '../lib/design/protocol';
import {
  componentChain,
  rootOf,
  fiberOf,
  cssPath,
  elementFacts,
  fallbackComponent,
  stableClasses,
  textOf,
  type FiberLike,
  type NodeLike,
} from './facts';

function node(
  tag: string,
  opts: { id?: string; classes?: string[]; attrs?: Record<string, string>; text?: string } = {},
): MutableNode {
  const el: MutableNode = {
    tagName: tag.toUpperCase(),
    id: opts.id ?? '',
    classList: opts.classes ?? [],
    parentElement: null,
    children: [],
    getAttribute: (name: string) => opts.attrs?.[name] ?? null,
    textContent: opts.text ?? '',
  };
  return el;
}
function append(parent: NodeLike, child: NodeLike): NodeLike {
  child.parentElement = parent;
  (parent as MutableNode).children.push(child);
  return child;
}
type MutableNode = NodeLike & { children: NodeLike[] };
const fn = (name: string) => Object.defineProperty(() => null, 'name', { value: name });

test('an element is the outermost of the components above it, up to another element', () => {
  const page: FiberLike = { type: fn('Page') };
  const card: FiberLike = { type: fn('Card'), return: { type: 'main', return: page } };
  const section: FiberLike = { type: 'section', return: card };
  const title: FiberLike = { type: 'h2', return: section };
  expect(rootOf(section)).toBe(1);
  expect(rootOf(title)).toBe(0);
  const link: FiberLike = {
    type: fn('Link'),
    return: { type: fn('Slot'), return: { type: fn('SeeMore'), return: card } },
  };
  // Slot is one of the skipped library components, as in `componentChain`.
  expect(rootOf({ type: 'a', return: link })).toBe(3);
});

describe('componentChain', () => {
  it("names the component and its owners, keeping the user's providers", () => {
    const checkout: FiberLike = { type: fn('CheckoutForm') };
    const provider: FiberLike = { type: fn('ThemeProvider'), return: checkout };
    const pay: FiberLike = { type: fn('PayButton'), return: provider };
    const host: FiberLike = { type: 'div', return: pay };
    expect(componentChain(host)).toEqual({
      component: 'PayButton',
      owners: ['ThemeProvider', 'CheckoutForm'],
      source: null,
    });
  });

  it('skips Next internals but keeps user components that look like wrappers', () => {
    const names = [
      'AppRouter',
      'ErrorBoundaryHandler',
      'OuterLayoutRouter',
      'InnerLayoutRouter',
      'RedirectBoundary',
      'NotFoundBoundary',
      'LoadingBoundary',
      'ScrollAndFocusHandler',
      'RenderFromTemplateContext',
      'Template',
      'SegmentViewNode',
      'ClientPageRoot',
      'ClientSegmentRoot',
      'HotReload',
      'DevRootHTTPAccessFallbackBoundary',
      'Suspense',
      'Fragment',
    ];
    let tree: FiberLike | null = null;
    // The user's: `Link` looks like Next's but is not on the skip list.
    for (const name of [...names, 'Link', 'AuthWrapper', 'CheckoutRouter', 'ThemeProvider', 'Cart'])
      tree = { type: fn(name), return: tree };
    const host: FiberLike = { type: 'li', return: tree };
    expect(componentChain(host)).toEqual({
      component: 'Cart',
      owners: ['ThemeProvider', 'CheckoutRouter', 'AuthWrapper', 'Link'],
      source: null,
    });
  });

  it('names memo(forwardRef(fn)) from its render function', () => {
    expect(componentChain({ type: { type: { render: fn('Field') } } }).component).toBe('Field');
  });

  it('wraps memo and forwardRef names and honours max', () => {
    const a: FiberLike = { type: { render: fn('Inner') } };
    const chain = ['A1', 'B2', 'C3', 'D4'].reduce<FiberLike>((ret, name) => ({ type: fn(name), return: ret }), a);
    expect(componentChain(chain, 2).owners).toEqual(['C3', 'B2']);
    expect(componentChain({ type: { type: fn('Memoed') } }).component).toBe('Memoed');
  });

  it('reads the source of React 18 and React 19', () => {
    const old: FiberLike = { type: fn('Card'), _debugSource: { fileName: '/@fs/app/src/Card.tsx?t=1', lineNumber: 7 } };
    expect(componentChain(old).source).toBe('/app/src/Card.tsx:7');
    const stack = {
      stack: [
        'Error',
        '    at jsxDEV (http://127.0.0.1:51000/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:200:10)',
        '    at PayButton (http://127.0.0.1:51000/src/checkout/PayButton.tsx?t=1:12:9)',
      ].join('\n'),
    };
    const fiber: FiberLike = { type: fn('PayButton'), _debugStack: stack };
    expect(componentChain({ type: 'button', return: fiber })).toEqual({
      component: 'PayButton',
      owners: [],
      source: 'src/checkout/PayButton.tsx:12',
    });
  });

  it('gives nothing for a page without React', () => {
    expect(componentChain(null)).toEqual({ component: null, owners: [], source: null });
  });

  it('survives cyclic fibers', () => {
    const a: FiberLike = { type: fn('Loop') };
    a.return = a;
    expect(componentChain(a).component).toBe('Loop');
  });
});

describe('fiberOf', () => {
  it('finds the React fiber key on an element', () => {
    const fiber = { type: 'div' };
    expect(fiberOf({ __reactFiber$abc: fiber })).toBe(fiber);
    expect(fiberOf({})).toBeNull();
  });
});

describe('fallbackComponent', () => {
  it('reads the nearest data-component', () => {
    const outer = node('section', { attrs: { 'data-component': 'Checkout' } });
    const inner = append(outer, append(outer, node('div')));
    expect(fallbackComponent(inner)).toBe('Checkout');
    expect(fallbackComponent(node('div'))).toBeNull();
  });
});

describe('textOf', () => {
  it('flattens whitespace and truncates', () => {
    expect(textOf(node('p', { text: '  Pay \n  now ' }))).toBe('Pay now');
    expect(textOf(node('p', { text: '   ' }))).toBeNull();
    const long = textOf(node('p', { text: 'x'.repeat(300) }), 10);
    expect(long).toBe('xxxxxxxxx…');
  });
});

describe('stableClasses', () => {
  it('drops generated and utility classes', () => {
    expect(stableClasses(['btn', 'css-1a2b3c', 'p-4', 'hover:bg-x', 'Card_root__a1B2c', 'primary'])).toEqual([
      'btn',
      'primary',
    ]);
  });
});

describe('cssPath', () => {
  function build() {
    const body = node('body');
    const main = append(body, node('main'));
    const form = append(main, node('form', { classes: ['checkout'] }));
    const b1 = append(form, node('button', { classes: ['btn'] }));
    const b2 = append(form, node('button', { classes: ['btn'] }));
    return { body, main, form, b1, b2 };
  }
  const all = (root: NodeLike): NodeLike[] => [root, ...Array.from(root.children).flatMap((c) => all(c))];
  // A tiny matcher for the selectors cssPath produces: a child-combinator chain of tag#id.class:nth-of-type(n).
  function uniqueIn(root: NodeLike, target: NodeLike) {
    return (selector: string) => {
      const steps = selector.split(' > ');
      const matches = all(root).filter((el) => {
        let cur: NodeLike | null = el;
        for (let i = steps.length - 1; i >= 0; i--) {
          if (!cur || !stepMatches(cur, steps[i] ?? '')) return false;
          cur = cur.parentElement;
        }
        return true;
      });
      return matches.length === 1 && matches[0] === target;
    };
  }
  function stepMatches(el: NodeLike, step: string): boolean {
    const nth = /:nth-of-type\((\d+)\)$/.exec(step);
    const rest = nth ? step.slice(0, nth.index) : step;
    const attr = /\[([\w-]+)="([^"]*)"\]/.exec(rest);
    if (attr && el.getAttribute(attr[1] ?? '') !== attr[2]) return false;
    const [tagId = '', ...classes] = (attr ? rest.replace(attr[0], '') : rest).split('.');
    const [tag, id] = tagId.split('#');
    if (el.tagName.toLowerCase() !== tag) return false;
    if (id && el.id !== id) return false;
    if (!classes.every((c) => Array.from(el.classList).includes(c))) return false;
    if (nth) {
      const same = Array.from(el.parentElement?.children ?? []).filter((s) => s.tagName === el.tagName);
      return same.indexOf(el) + 1 === Number(nth[1]);
    }
    return true;
  }

  it('climbs when a step alone is ambiguous', () => {
    const body = node('body');
    const a = append(body, node('section', { classes: ['a'] }));
    const b = append(body, node('section', { classes: ['b'] }));
    append(a, node('span'));
    const target = append(b, node('span'));
    expect(cssPath(target, uniqueIn(body, target))).toBe('section.b > span');
  });

  it('prefers a stable id', () => {
    const { body } = build();
    const el = append(body, node('div', { id: 'app' }));
    expect(cssPath(el, uniqueIn(body, el))).toBe('div#app');
  });

  it('uses stable classes, then nth-of-type, and is unique', () => {
    const { body, form, b1, b2 } = build();
    expect(cssPath(form, uniqueIn(body, form))).toBe('form.checkout');
    expect(cssPath(b1, uniqueIn(body, b1))).toBe('button.btn:nth-of-type(1)');
    expect(cssPath(b2, uniqueIn(body, b2))).toBe('button.btn:nth-of-type(2)');
  });

  it('skips a generated id', () => {
    const body = node('body');
    const el = append(body, node('div', { id: ':r1:' }));
    expect(cssPath(el, uniqueIn(body, el))).toBe('div');
  });

  it('uses data-testid', () => {
    const body = node('body');
    append(body, node('div'));
    const el = append(body, node('div', { attrs: { 'data-testid': 'cart' } }));
    expect(cssPath(el, uniqueIn(body, el))).toBe('div[data-testid="cart"]');
  });
});

describe('elementFacts', () => {
  const layout = {
    display: 'flex',
    position: 'static',
    flexDirection: 'row',
    gap: '8px',
    padding: '12px 16px',
    margin: '0px',
    gridTemplateColumns: 'none',
    justifyContent: 'center',
    alignItems: 'center',
  };
  const page = () => {
    const body = node('body');
    const form = append(body, node('form', { attrs: { 'data-component': 'CheckoutForm' } }));
    const button = append(form, node('button', { classes: ['pay', 'px-4'], text: '  Pay   now ' }));
    return button;
  };

  it('describes an element in viewport and document coordinates', () => {
    const facts = elementFacts({
      el: page(),
      fiber: null,
      rect: { x: 10, y: 20, width: 120, height: 40 },
      scroll: { x: 0, y: 300 },
      layout,
      attributes: [
        { name: 'class', value: 'pay px-4' },
        { name: 'type', value: 'submit' },
      ],
      unique: () => true,
    });
    expect(facts).toMatchObject({
      path: 'button.pay',
      tag: 'button',
      component: 'CheckoutForm',
      owners: [],
      source: null,
      text: 'Pay now',
      rect: { x: 10, y: 20, width: 120, height: 40 },
      docRect: { x: 10, y: 320, width: 120, height: 40 },
      classes: ['pay', 'px-4'],
      layout,
    });
    expect({ ...facts.attributes }).toEqual({ type: 'submit' });
  });

  it('stays within what the canvas accepts, whatever the page holds', () => {
    const attributes = [
      { name: '__proto__', value: 'x' },
      { name: 'style', value: 'x'.repeat(5000) },
      ...Array.from({ length: 100 }, (_, i) => ({ name: `data-a${i}`, value: String(i) })),
    ];
    const el = node('div', { classes: Array.from({ length: 300 }, (_, i) => `c${i}`), text: 'y'.repeat(5000) });
    const facts = elementFacts({
      el,
      fiber: { type: fn('Card') },
      rect: { x: 0, y: 0, width: 1, height: 1 },
      scroll: { x: 0, y: 0 },
      layout,
      attributes,
      unique: () => true,
    });
    expect(Object.keys(facts.attributes)).toHaveLength(64);
    expect(facts.attributes.style).toHaveLength(1000);
    expect(facts.classes).toHaveLength(50);
    expect(facts.component).toBe('Card');
    const message = parseFrameMessage({
      protocol: 'ava-frame/1',
      frameId: 'f1',
      type: 'selected',
      facts,
      additive: false,
      trail: [],
    });
    expect(message).not.toBeNull();
  });
});
