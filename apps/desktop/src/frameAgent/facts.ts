// What the frame agent says about an element, as pure functions over plain inputs (ported from lib/annotator.js).
import type { ElementFacts, FrameRect } from '../lib/design/protocol';

export type NodeLike = {
  tagName: string;
  id: string;
  classList: ArrayLike<string>;
  parentElement: NodeLike | null;
  children: ArrayLike<NodeLike>;
  getAttribute(name: string): string | null;
  textContent: string | null;
};

export type FiberLike = {
  type?: unknown;
  elementType?: unknown;
  return?: FiberLike | null;
  child?: FiberLike | null;
  sibling?: FiberLike | null;
  alternate?: FiberLike | null;
  _debugSource?: { fileName: string; lineNumber: number };
  _debugStack?: { stack?: string };
};

export type { FrameRect };

// Wrappers that say nothing about where the element is written: React's own and Next's internals, by exact name.
// User components that merely look like wrappers (ThemeProvider, AuthWrapper, Link) are kept.
const SKIPPED_COMPONENTS = new Set([
  'Fragment',
  'Profiler',
  'Suspense',
  'StrictMode',
  'Provider',
  'Consumer',
  'Routes',
  'Route',
  'Outlet',
  'Slot',
  'Primitive',
  'AppRouter',
  'ErrorBoundaryHandler',
  'ScrollAndFocusHandler',
  'HotReload',
  'ClientPageRoot',
  'ClientSegmentRoot',
  'SegmentViewNode',
  'Template',
  'RenderFromTemplateContext',
  'OuterLayoutRouter',
  'InnerLayoutRouter',
  'RedirectBoundary',
  'NotFoundBoundary',
  'LoadingBoundary',
  'DevRootHTTPAccessFallbackBoundary',
]);

const FIBER_DEPTH = 40;

function escapeIdent(value: string): string {
  const css = (globalThis as { CSS?: { escape?: (v: string) => string } }).CSS;
  if (css?.escape) return css.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => '\\' + ch);
}

// Generated class names (CSS modules, styled-components, emotion) change with every build.
function generated(name: string): boolean {
  return (
    name.length > 40 ||
    /^(css|sc|jsx|emotion|svelte)-[\w-]+$/.test(name) ||
    /__[\w-]*[A-Za-z0-9]{5}$/.test(name) ||
    (/^[A-Za-z0-9_-]{8,}$/.test(name) && /\d/.test(name) && /[A-Z]/.test(name) && /[a-z]/.test(name))
  );
}

// Utility classes (Tailwind's `p-4`, `hover:bg-x`, `w-[12px]`) describe the look, not the element.
function utility(name: string): boolean {
  return /[:[\]/!.]/.test(name) || /^-?[a-z]{1,3}-\d/.test(name);
}

/** The classes that name the element, without generated and utility ones. */
export function stableClasses(classes: string[]): string[] {
  return classes.filter((name) => name && !generated(name) && !utility(name));
}

function stableId(el: NodeLike): string | null {
  const id = el.id;
  // React's useId (`:r1:`, `«r1»`) and numbered ids change between renders.
  if (!id || /^[:«]|[:»]$/.test(id) || /\d{3,}/.test(id) || generated(id)) return null;
  return id;
}

function part(el: NodeLike): string {
  const tag = el.tagName.toLowerCase();
  const id = stableId(el);
  if (id) return `${tag}#${escapeIdent(id)}`;
  const testId = el.getAttribute('data-testid');
  const test = testId || el.getAttribute('data-test');
  if (test && test.length < 60) {
    return `${tag}[${testId ? 'data-testid' : 'data-test'}="${test.replace(/["\\]/g, '\\$&')}"]`;
  }
  const classes = stableClasses(Array.from(el.classList)).slice(0, 2);
  return tag + classes.map((name) => '.' + escapeIdent(name)).join('');
}

function nthOfType(el: NodeLike): string {
  const siblings = Array.from(el.parentElement?.children ?? []).filter((s) => s.tagName === el.tagName);
  return siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(el) + 1})` : '';
}

/**
 * The shortest selector, built from the element up, that finds this element and no other: an id or test id ends it,
 * a position among same-tag siblings is added only where it is needed. `unique` says whether a selector finds
 * exactly this element.
 */
export function cssPath(el: NodeLike, unique: (selector: string) => boolean): string {
  const parts: string[] = [];
  for (let current: NodeLike | null = el; current && parts.length < 12; current = current.parentElement) {
    const tag = current.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body') break;
    let piece = part(current);
    if (unique([piece, ...parts].join(' > '))) return [piece, ...parts].join(' > ');
    if (!stableId(current)) piece += nthOfType(current);
    parts.unshift(piece);
    const selector = parts.join(' > ');
    if (unique(selector)) return selector;
  }
  return parts.join(' > ') || el.tagName.toLowerCase();
}

function cleanPath(path: string): string {
  return path
    .replace(/[?#].*$/, '')
    .replace(/^(webpack-internal|webpack|turbopack):\/\/\/(\[project\]\/|\.\/)?/, '')
    .replace(/^https?:\/\/[^/]+\//, '')
    .replace(/^file:\/\//, '')
    .replace(/^\/@fs\//, '/')
    .replace(/^\.\//, '');
}

/** A component's own name; null for an element, a wrapper of React's or Next's, or one a build shortened. */
export function componentName(type: unknown): string | null {
  if (!type || typeof type === 'string') return null;
  const t = type as {
    displayName?: string;
    name?: string;
    render?: { displayName?: string; name?: string };
    type?: { displayName?: string; name?: string; render?: { displayName?: string; name?: string } };
  };
  const name =
    t.displayName ||
    t.name ||
    t.render?.displayName ||
    t.render?.name ||
    t.type?.displayName ||
    t.type?.name ||
    t.type?.render?.displayName ||
    t.type?.render?.name;
  return name && name.length > 1 && !SKIPPED_COMPONENTS.has(name) ? name : null;
}

// React 19 keeps where an element was created as a stack (`_debugStack`); the first frame outside React's own files
// is the component's JSX, as the dev server serves it.
function stackSource(stack: { stack?: string } | undefined): string | null {
  for (const line of String(stack?.stack ?? '').split('\n')) {
    const found = /(?:\(|at |@)((?:https?|file|webpack[\w-]*):\/\/[^\s)]+?):(\d+):\d+\)?\s*$/.exec(line);
    if (!found) continue;
    const file = cleanPath(found[1] ?? '');
    if (/node_modules|\.vite\/deps|react-dom|react-jsx|jsx-dev-runtime|\/react\.|chunk-/.test(file)) continue;
    return `${file}:${found[2]}`;
  }
  return null;
}

/** The React fiber a dev build attaches to a DOM element, if any. */
export function fiberOf(el: object): FiberLike | null {
  const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
  return key ? ((el as Record<string, FiberLike>)[key] ?? null) : null;
}

/** The nearest component of a fiber, the components that render it (skipping wrappers) and where it is written. */
export function componentChain(
  fiber: FiberLike | null,
  max = 6,
): { component: string | null; owners: string[]; source: string | null } {
  let component: string | null = null;
  let source: string | null = null;
  const owners: string[] = [];
  const seen = new Set<FiberLike>();
  for (let f = fiber, depth = 0; f && depth < FIBER_DEPTH && !seen.has(f); f = f.return ?? null, depth++) {
    seen.add(f);
    const name = componentName(f.type || f.elementType);
    if (!source) {
      const src = f._debugSource;
      if (src?.fileName) source = `${cleanPath(src.fileName)}:${src.lineNumber}`;
      else if (f._debugStack) source = stackSource(f._debugStack);
    }
    if (!name) continue;
    if (!component) component = name;
    else if (owners.length < max && owners[owners.length - 1] !== name) owners.push(name);
  }
  return { component, owners, source };
}

/**
 * How many of `componentChain`'s names, the nearest first, the element is the outermost element of: what is said on a
 * use of those components (`<Button className>`) reaches it. None when another element stands between them.
 */
export function rootOf(fiber: FiberLike | null): number {
  let count = 0;
  let last: string | null = null;
  const seen = new Set<FiberLike>();
  for (
    let f = fiber?.return ?? null, depth = 0;
    f && depth < FIBER_DEPTH && !seen.has(f);
    f = f.return ?? null, depth++
  ) {
    seen.add(f);
    if (typeof f.type === 'string') break;
    const name = componentName(f.type || f.elementType);
    if (name && name !== last) {
      count++;
      last = name;
    }
  }
  return count;
}

/** For a page without React: the nearest `data-component`. */
export function fallbackComponent(el: NodeLike): string | null {
  for (let node: NodeLike | null = el; node; node = node.parentElement) {
    const name = node.getAttribute('data-component');
    if (name) return name;
  }
  return null;
}

/** The element's text on one line, cut at `max` characters; null when there is none. */
export function textOf(el: NodeLike, max = 120): string | null {
  const flat = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

const MAX_CLASSES = 50;
const MAX_ATTRIBUTES = 64;
const MAX_ATTRIBUTE_VALUE = 1000;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** What the agent reads off a live element; `elementFacts` turns it into what the canvas is told. */
export type ElementInput = {
  el: NodeLike;
  fiber: FiberLike | null;
  /** The border box, relative to the frame's viewport. */
  rect: FrameRect;
  scroll: { x: number; y: number };
  layout: ElementFacts['layout'];
  attributes: ArrayLike<{ name: string; value: string }>;
  unique: (selector: string) => boolean;
};

/** The facts about an element, within the sizes the canvas's parser accepts. */
export function elementFacts(input: ElementInput): ElementFacts {
  const { el, rect, scroll } = input;
  const chain = componentChain(input.fiber);
  const attributes: Record<string, string> = Object.create(null);
  let kept = 0;
  for (const { name, value } of Array.from(input.attributes)) {
    if (kept >= MAX_ATTRIBUTES) break;
    if (name === 'class' || UNSAFE_KEYS.has(name)) continue;
    attributes[name] = value.length > MAX_ATTRIBUTE_VALUE ? value.slice(0, MAX_ATTRIBUTE_VALUE - 1) + '…' : value;
    kept++;
  }
  return {
    path: cssPath(el, input.unique),
    tag: el.tagName.toLowerCase(),
    component: chain.component ?? fallbackComponent(el),
    owners: chain.owners,
    source: chain.source,
    text: textOf(el),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    docRect: { x: rect.x + scroll.x, y: rect.y + scroll.y, width: rect.width, height: rect.height },
    classes: Array.from(el.classList).slice(0, MAX_CLASSES),
    layout: { ...input.layout },
    attributes,
  };
}
