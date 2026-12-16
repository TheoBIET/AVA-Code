// The elements of a page as the layers panel lists them: what is on screen, named by component where there is one, the
// bare wrappers left out. As pure functions over plain inputs.
import type { TreeRow } from '../lib/design/protocol';
import { componentName, type FiberLike, type NodeLike, textOf } from './facts';

/** Never drawn, or not the app's: the dev tools' and the agent's own. */
const SKIPPED = new Set([
  'ava-frame-bare',
  'ava-frame-overlay',
  'base',
  'head',
  'link',
  'meta',
  'next-route-announcer',
  'nextjs-portal',
  'noscript',
  'script',
  'style',
  'template',
  'title',
]);
/** Elements read whole: what is inside is not a layer. */
const WHOLE = new Set(['svg', 'canvas', 'video', 'audio', 'iframe', 'select', 'picture']);
const PLAIN = new Set(['div', 'span']);
/** Components that only carry something for those below: they name nothing on screen. */
const CARRIER = /(Provider|Context|Boundary)$/;
/** A name a library's build shortened (`_e`, `Tn`). */
const SHORTENED = /^(_.*|.{1,2})$/;
const MAX_TEXT = 80;
/** The most rows told at once. */
export const MAX_ROWS = 600;

export type TreeDeps<N extends NodeLike> = {
  /** Whether the element takes room on screen. */
  visible: (el: N) => boolean;
  component: (el: N) => string | null;
  /** Its own text, without its children's. */
  ownText: (el: N) => boolean;
  path: (el: N) => string;
  childrenOf: (el: N) => N[];
};

const tagOf = (el: NodeLike) => el.tagName.toLowerCase();

/**
 * The component `fiber`'s element is the whole of: the outermost one that renders this element and nothing beside it.
 * Null for an element in the middle of a component.
 */
export function rootComponent(fiber: FiberLike | null): string | null {
  let name: string | null = null;
  let current = fiber;
  for (let depth = 0; current && depth < 40; depth++) {
    const parent: FiberLike | null = current.return ?? null;
    if (!parent || typeof parent.type === 'string' || current.sibling) break;
    // React keeps two copies of a fiber: either may be the parent's child.
    if (parent.child !== current && parent.child?.alternate !== current) break;
    const own = componentName(parent.type || parent.elementType);
    if (own && !CARRIER.test(own) && !SHORTENED.test(own)) name = own;
    current = parent;
  }
  return name;
}

function layersOf<N extends NodeLike>(el: N, deps: TreeDeps<N>): N[] {
  if (WHOLE.has(tagOf(el))) return [];
  return deps.childrenOf(el).filter((child) => !SKIPPED.has(tagOf(child)) && deps.visible(child));
}

/** `el`, or the one element inside it when it is a bare wrapper: no component, no text, nothing else in it. */
function unwrapped<N extends NodeLike>(el: N, deps: TreeDeps<N>, root: N | null = null): N {
  let current = el;
  while ((current === root || (PLAIN.has(tagOf(current)) && !deps.component(current))) && !deps.ownText(current)) {
    const inside = layersOf(current, deps);
    const [only] = inside;
    if (!only || inside.length > 1) break;
    current = only;
  }
  return current;
}

function labelOf<N extends NodeLike>(el: N, leaf: boolean, deps: TreeDeps<N>): string | null {
  const said = el.getAttribute('aria-label') || el.getAttribute('alt');
  if (said) return said.slice(0, MAX_TEXT);
  return leaf || deps.ownText(el) || /^(h[1-6]|a|button|p|label)$/.test(tagOf(el)) ? textOf(el, MAX_TEXT) : null;
}

/** The rows of `body`'s elements, those of `open` (by path) with what is in them; `cut` when there are too many. */
export function treeRows<N extends NodeLike>(
  body: N,
  open: ReadonlySet<string>,
  deps: TreeDeps<N>,
  max = MAX_ROWS,
): { rows: TreeRow[]; cut: boolean } {
  const rows: TreeRow[] = [];
  let cut = false;
  const list = (parent: N, depth: number) => {
    for (const child of layersOf(parent, deps)) {
      if (rows.length >= max) {
        cut = true;
        return;
      }
      const el = unwrapped(child, deps);
      const parentRow = layersOf(el, deps).length > 0;
      const path = deps.path(el);
      const opened = parentRow && open.has(path);
      rows.push({
        path,
        tag: tagOf(el),
        component: deps.component(el),
        text: labelOf(el, !parentRow, deps),
        depth,
        parent: parentRow,
        open: opened,
      });
      if (opened) list(el, depth + 1);
    }
  };
  // The app's root element (`#root`, a layout's bare div) is no layer: the list starts with what is in it.
  list(unwrapped(body, deps, body), 0);
  return { rows, cut };
}
