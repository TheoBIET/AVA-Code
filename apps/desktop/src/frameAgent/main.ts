// The frame agent: the script the design proxy puts into every page a canvas frame shows (built into
// `src-tauri/resources/frame-agent.js`). It answers the canvas's hovers, selections, anchor tracking and captures,
// and draws the hover and selection boxes in a layer of its own. It runs inside any app: it never throws into the
// page and never changes the page's DOM beyond its own layer, and it does nothing outside an AVA frame.
import { getFontEmbedCSS, toSvg } from 'html-to-image';

import { screenAreas } from '../lib/design/installed';
import { writtenMobileFirst } from '../lib/design/mobileFirst';
import {
  frameIdFromName,
  installedFromName,
  LOOK_PROPERTIES,
  parseCanvasMessage,
  PROTOCOL,
  type CanvasMessage,
  type ElementFacts,
  type ElementLook,
  type FrameMessage,
  type FrameRect,
} from '../lib/design/protocol';
import { cannotCapture, captureScale, copiedStyles, usedStyles } from './capture';
import { drawUntilStable, fingerprint } from './draw';
import { cssPath, elementFacts, fiberOf, rootOf, textOf } from './facts';
import { install } from './installed';
import { atPlace, placeOf, Preview, readSheets, seesThrough, type SheetRule, still } from './looks';
import { bands, labelPosition, labelText, outline, type Sides } from './overlay';
import { countRequests, untilQuiet } from './quiet';
import { BLANK, withProxiedReads } from './resources';
import { showsSomething } from './shown';
import { rootComponent, treeRows } from './tree';
import { candidates, isAllowed, parseParents, replyTarget } from './trust';
import { clip, errorText, onlyChanges, throttle, withTimeout } from './util';

type Outgoing<M = FrameMessage> = M extends unknown ? Omit<M, 'protocol' | 'frameId'> : never;
type Box = { left: number; top: number; width: number; height: number };
type Selection = { el: Element; label: string };
type Layer = {
  host: HTMLElement;
  root: ShadowRoot;
  margin: HTMLDivElement;
  padding: HTMLDivElement;
  boxes: HTMLDivElement[];
  hover: HTMLDivElement;
  label: HTMLDivElement;
};

const ACCENT = '#5a5fe4';
/** The proxy's "The dev server isn't answering" page carries this tag. */
const DOWN = 'meta[name="ava-frame-state"][content="down"]';
const WAIT_MS = 5_000;
/** A page this old has shown itself: its captures only wait for a change under way. */
const SETTLED_AGE_MS = 10_000;
const YOUNG = { quietMs: 500, maxMs: 6_000 };
const SETTLED = { quietMs: 150, maxMs: 1_000 };
/** Once a page draws something: a moment more for what comes with it, so it appears whole. */
const APPEARED = { quietMs: 200, maxMs: 1_200 };
const SHOWN_STEP_MS = 100;
const CAPTURE_MS = 15_000;
/** The options of the capture's own requests, which tell them from the page's (`withProxiedReads`). */
const OWN_READ: RequestInit = {
  credentials: 'same-origin',
  // As an image of the page asks: a server that picks the format (Next's) would answer a JPEG, with no transparency.
  headers: { Accept: 'image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5' },
};
const DRAW_MS = 3_000;
const LOOK_MS = 300;
/** How long a written change has to show in the page, and its style once its class is there. */
const KEEP_MS = 15_000;
const STYLE_MS = 4_000;
const ANCHORS_MS = 100;
const TREE_MS = 400;
const MAX_PNG = 25_000_000;
const MAX_SELECTED = 50;
const MAX_REATTACH = 100;
const LABEL_HEIGHT = 18;

/** Runs `fn`, swallowing anything it throws: the agent never throws into the page. */
function safe<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    try {
      fn(...args);
    } catch {
      // Nothing of the agent's may break the page.
    }
  };
}

function css(el: HTMLElement, styles: Record<string, string>, important = false): void {
  for (const [name, value] of Object.entries(styles)) el.style.setProperty(name, value, important ? 'important' : '');
}

function px(value: string): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function query(path: string): Element | null {
  try {
    return document.querySelector(path);
  } catch {
    return null;
  }
}

function unique(selector: string): boolean {
  try {
    return document.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

function rectOf(el: Element): FrameRect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function here(): string {
  return location.pathname + location.search + location.hash;
}

function hasReact(): boolean {
  const keyed = (node: object | null | undefined) =>
    !!node && Object.keys(node).some((key) => key.startsWith('__react') || key === '_reactRootContainer');
  // None yet while the document's head is parsed.
  const body = document.querySelector('body');
  if (keyed(document) || keyed(document.documentElement) || keyed(body)) return true;
  for (const child of Array.from(body ? body.children : []).slice(0, 20)) {
    if (keyed(child)) return true;
    for (const grandchild of Array.from(child.children).slice(0, 20)) if (keyed(grandchild)) return true;
  }
  return false;
}

/** The page's own background, for the part of a frame capture the root element does not cover. */
function pageBackground(): string {
  const roots: (Element | null)[] = [document.body, document.documentElement];
  for (const el of roots) {
    if (!el) continue;
    const color = getComputedStyle(el).backgroundColor;
    if (color && color !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(color)) return color;
  }
  return '#ffffff';
}

/** The computed properties a capture of `scope` copies (`copiedStyles`, `usedStyles`). */
function stylesOf(scope: Element): string[] {
  // Bare elements to compare with, out of reach of the page's style sheets and drawing nothing.
  const host = document.createElement('ava-frame-bare');
  css(host, { all: 'initial', display: 'none' }, true);
  const root = host.attachShadow({ mode: 'closed' });
  const known = new Map<string, CSSStyleDeclaration>();
  const bare = (namespace: string | null, name: string) => {
    const key = `${namespace} ${name}`;
    let style = known.get(key);
    if (!style) {
      const el = document.createElementNS(namespace, name);
      root.appendChild(el);
      style = getComputedStyle(el);
      known.set(key, style);
    }
    return style;
  };
  document.documentElement.appendChild(host);
  try {
    const pairs: [CSSStyleDeclaration, CSSStyleDeclaration][] = [];
    for (const el of [scope, ...Array.from(scope.querySelectorAll('*'))]) {
      if (el === host) continue;
      pairs.push([getComputedStyle(el), bare(el.namespaceURI, el.localName)]);
      for (const pseudo of ['::before', '::after']) {
        const style = getComputedStyle(el, pseudo);
        if (style.content && style.content !== 'none' && style.content !== 'normal') {
          pairs.push([style, bare('http://www.w3.org/1999/xhtml', 'span')]);
        }
      }
    }
    return usedStyles(copiedStyles(getComputedStyle(document.documentElement)), pairs);
  } finally {
    host.remove();
  }
}

/** The picture of `svg` (`toSvg`) at `ratio`, over `background` when there is one. */
async function picture(svg: string, ratio: number, background: string | undefined): Promise<HTMLCanvasElement> {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.addEventListener('load', () => resolve(), { once: true });
    image.addEventListener('error', () => reject(new Error('The page is too heavy to draw.')), { once: true });
    image.src = svg;
  });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * ratio));
  canvas.height = Math.max(1, Math.round(image.height * ratio));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('The page could not be drawn.');
  const { width, height } = canvas;
  const once = () => {
    context.clearRect(0, 0, width, height);
    if (background) {
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
    }
    context.drawImage(image, 0, 0, width, height);
    return fingerprint(context.getImageData(0, 0, width, height).data);
  };
  // Nothing inside to wait for: once is enough.
  if (!/data%3Aimage|data:image/i.test(svg.slice(5))) once();
  else {
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    await drawUntilStable({ draw: once, now: () => performance.now(), wait }, DRAW_MS);
  }
  return canvas;
}

/** Whether the page draws anything yet (`showsSomething`). */
function drawsSomething(): boolean {
  if (!document.body) return false;
  return showsSomething<Element>(document.body, {
    tag: (el) => el.tagName,
    childrenOf: (el) => Array.from(el.children),
    ownText: (el) => Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && !!n.nodeValue?.trim()),
    visible: (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden';
    },
  });
}

/** Waits for the page to be done showing itself: its requests answered and its DOM at rest (`untilQuiet`). */
async function rest(pending: () => number, limits?: { quietMs: number; maxMs: number }): Promise<void> {
  let changedAt = -Infinity;
  const changes = new MutationObserver(() => {
    changedAt = performance.now();
  });
  changes.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  try {
    await untilQuiet(
      {
        loaded: () => document.readyState === 'complete',
        pending,
        changedAt: () => changedAt,
        now: () => performance.now(),
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      },
      limits ?? (performance.now() > SETTLED_AGE_MS ? SETTLED : YOUNG),
    );
  } finally {
    changes.disconnect();
  }
}

/** Fonts and the images still loading in `scope`, at most `WAIT_MS`. */
async function settle(scope: Element, viewportOnly: boolean): Promise<void> {
  const pending = Array.from(document.images).filter((img) => {
    if (img.complete || !scope.contains(img)) return false;
    // A lazy image off screen does not load until it is scrolled to: waiting for it costs the whole wait.
    if (!viewportOnly && img.loading !== 'lazy') return true;
    const r = img.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  });
  const loads = pending.map(
    (img) =>
      new Promise<void>((resolve) => {
        img.addEventListener('load', () => resolve(), { once: true });
        img.addEventListener('error', () => resolve(), { once: true });
      }),
  );
  await Promise.race([
    Promise.all([document.fonts.ready, ...loads]),
    new Promise((resolve) => setTimeout(resolve, WAIT_MS)),
  ]);
}

function start(): void {
  // Only while the script first runs: `currentScript` is null afterwards (and for a module, as the demo pages load).
  const parents = parseParents(document.currentScript?.getAttribute('data-parents'));
  if ('__avaFrameAgent' in window || window.parent === window) return;
  const frameId = frameIdFromName(window.name);
  // No id: the page is open outside AVA.
  if (!frameId) return;
  Object.defineProperty(window, '__avaFrameAgent', { value: true });
  const parent = window.parent;
  const pending = countRequests(window);

  let zoom = 1;
  let mode: 'select' | 'interact' | 'comment' = 'select';
  let hovered: Element | null = null;
  let selected: Selection[] = [];
  let anchors: { id: string; path: string }[] = [];
  let treeOpen: Set<string> | null = null;
  let layer: Layer | null = null;
  let observer: MutationObserver | null = null;
  let reattached = 0;
  let lastUrl = here();
  let lastScroll = { x: scrollX, y: scrollY };
  let lastError = { message: '', at: 0 };
  let saidReact = false;
  let fontCss: { key: string; css: Promise<string | undefined> } | null = null;

  // The parent's origin, once verified: what the browser says it is, else learnt from its first message.
  const own = location.origin;
  const ancestor = 'ancestorOrigins' in location ? location.ancestorOrigins.item(0) : null;
  let verified: string | null = ancestor && isAllowed(ancestor, parents, own) ? ancestor : null;

  // Until the parent is verified, a message goes to each origin it may have: a browser drops it unless one matches.
  const post = (message: Outgoing) => {
    const data = { protocol: PROTOCOL, frameId, ...message };
    for (const target of verified ? [replyTarget(verified)] : candidates(parents, own)) {
      try {
        parent.postMessage(data, target);
      } catch {
        // The canvas went away, or the engine refused the target origin.
      }
    }
  };

  if (installedFromName(window.name)) {
    const said = onlyChanges((fit: { cover: boolean; translucent: boolean }) => post({ type: 'fit', ...fit }));
    install(screenAreas(innerWidth, innerHeight), said.send);
  }

  const describe = (el: Element): ElementFacts | null => {
    try {
      const style = getComputedStyle(el);
      return elementFacts({
        el,
        fiber: fiberOf(el),
        rect: rectOf(el),
        scroll: { x: scrollX, y: scrollY },
        layout: {
          display: style.display,
          position: style.position,
          flexDirection: style.flexDirection,
          gap: style.gap,
          padding: style.padding,
          margin: style.margin,
          gridTemplateColumns: style.gridTemplateColumns,
          justifyContent: style.justifyContent,
          alignItems: style.alignItems,
        },
        attributes: el.attributes,
        unique,
      });
    } catch {
      return null;
    }
  };

  // The element under a point of the frame's viewport; the agent's own layer takes no pointer, and is skipped anyway.
  const at = (x: number, y: number): Element | null => {
    let over: Element | null = null;
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === layer?.host) continue;
      // A card's whole-card link, laid over it and showing nothing: what is seen under it is what is meant.
      if (el !== document.documentElement && seesThrough(el, getComputedStyle(el))) {
        over ??= el;
        continue;
      }
      return el === document.documentElement || el === document.body
        ? (over ?? (el === document.body ? el : null))
        : el;
    }
    return over;
  };

  // ---- The layer: one fixed element in a closed shadow root, styled through the CSSOM so a page's CSP allows it.

  const part = (root: ShadowRoot, styles: Record<string, string>): HTMLDivElement => {
    const div = document.createElement('div');
    css(div, {
      position: 'absolute',
      'box-sizing': 'border-box',
      margin: '0',
      padding: '0',
      'pointer-events': 'none',
      display: 'none',
      ...styles,
    });
    root.appendChild(div);
    return div;
  };

  const attach = () => {
    if (!layer || layer.host.isConnected || reattached >= MAX_REATTACH) return;
    reattached++;
    document.documentElement.appendChild(layer.host);
  };

  const ensureLayer = (): Layer => {
    if (layer) {
      attach();
      return layer;
    }
    const host = document.createElement('ava-frame-overlay');
    css(host, { all: 'initial' }, true);
    css(
      host,
      {
        position: 'fixed',
        inset: '0',
        'pointer-events': 'none',
        'z-index': '2147483647',
        display: 'block',
        overflow: 'visible',
        visibility: 'visible',
        opacity: '1',
        transform: 'none',
      },
      true,
    );
    const root = host.attachShadow({ mode: 'closed' });
    layer = {
      host,
      root,
      margin: part(root, { 'border-style': 'solid', 'border-color': 'rgba(246, 178, 107, 0.4)' }),
      padding: part(root, { 'border-style': 'solid', 'border-color': 'rgba(147, 196, 125, 0.45)' }),
      boxes: [],
      hover: part(root, { 'border-style': 'dashed', 'border-color': ACCENT }),
      label: part(root, {
        background: ACCENT,
        color: '#ffffff',
        'font-family': '-apple-system, BlinkMacSystemFont, system-ui, sans-serif',
        'font-weight': '500',
        'white-space': 'nowrap',
      }),
    };
    document.documentElement.appendChild(host);
    watch();
    return layer;
  };

  const place = (div: HTMLDivElement, box: Box, extra: Record<string, string> = {}) => {
    css(div, {
      display: 'block',
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
      ...extra,
    });
  };
  const hide = (div: HTMLDivElement) => css(div, { display: 'none' });
  const sides = (s: Sides) => `${s.top}px ${s.right}px ${s.bottom}px ${s.left}px`;
  const sidesOf = (style: CSSStyleDeclaration, prefix: string, suffix = ''): Sides => ({
    top: px(style.getPropertyValue(`${prefix}-top${suffix}`)),
    right: px(style.getPropertyValue(`${prefix}-right${suffix}`)),
    bottom: px(style.getPropertyValue(`${prefix}-bottom${suffix}`)),
    left: px(style.getPropertyValue(`${prefix}-left${suffix}`)),
  });

  let blank = true;
  const draw = () => {
    if (!hovered && selected.length === 0) {
      // Nothing to show: hide what was shown once, then cost nothing.
      if (layer && !blank) {
        for (const div of [layer.margin, layer.padding, layer.hover, layer.label, ...layer.boxes]) hide(div);
      }
      blank = true;
      return;
    }
    blank = false;
    const l = ensureLayer();
    // Elements an SPA removed leave the selection here, not only on a navigation: they are not kept alive.
    selected = selected.filter((s) => s.el.isConnected);
    const shown = selected;
    while (l.boxes.length < shown.length) {
      const box = part(l.root, { 'border-style': 'solid', 'border-color': ACCENT });
      l.root.insertBefore(box, l.hover);
      l.boxes.push(box);
    }
    l.boxes.forEach((div, i) => {
      const s = shown[i];
      if (!s) return hide(div);
      const o = outline(rectOf(s.el), zoom);
      place(div, o, { 'border-width': `${o.border}px` });
    });

    const primary = shown[shown.length - 1];
    if (primary) {
      const rect = rectOf(primary.el);
      const style = getComputedStyle(primary.el);
      const b = bands(rect, {
        margin: sidesOf(style, 'margin'),
        border: sidesOf(style, 'border', '-width'),
        padding: sidesOf(style, 'padding'),
      });
      place(l.margin, outline(b.margin.rect, zoom), { 'border-width': sides(b.margin.sides) });
      place(l.padding, outline(b.padding.rect, zoom), { 'border-width': sides(b.padding.sides) });
      const scale = 1 / (zoom > 0 ? zoom : 1);
      const height = LABEL_HEIGHT * scale;
      const spot = labelPosition(rect, height);
      l.label.textContent = primary.label;
      css(l.label, {
        display: 'block',
        left: `${spot.left}px`,
        top: `${spot.top}px`,
        height: `${height}px`,
        'font-size': `${11 * scale}px`,
        'line-height': `${height}px`,
        padding: `0 ${5 * scale}px`,
        'border-radius': `${3 * scale}px`,
      });
    } else {
      hide(l.margin);
      hide(l.padding);
      hide(l.label);
    }

    if (hovered && hovered.isConnected && mode !== 'interact' && !shown.some((s) => s.el === hovered)) {
      const o = outline(rectOf(hovered), zoom);
      place(l.hover, o, { 'border-width': `${o.border}px` });
    } else {
      hide(l.hover);
    }
  };

  let drawQueued = false;
  const scheduleDraw = () => {
    if (drawQueued || (!hovered && selected.length === 0)) return;
    drawQueued = true;
    requestAnimationFrame(
      safe(() => {
        drawQueued = false;
        draw();
      }),
    );
  };

  // ---- Anchors: where the elements comments are pinned to are now, relative to the viewport.

  // Only when they moved: a page animating its styles would otherwise post the same rects ten times a second.
  const anchorPost = onlyChanges((rects: Record<string, FrameRect | null>) => post({ type: 'anchors', rects }));
  const sendAnchors = () => {
    if (anchors.length === 0) return;
    const rects: Record<string, FrameRect | null> = Object.create(null);
    for (const anchor of anchors) {
      const el = query(anchor.path);
      rects[anchor.id] = el && el.getClientRects().length > 0 ? rectOf(el) : null;
    }
    anchorPost.send(rects);
  };
  const anchorsSoon = throttle(safe(sendAnchors), ANCHORS_MS);

  // ---- The tree: the page's elements for the layers panel, told again when they change.

  const treePost = onlyChanges((tree: ReturnType<typeof treeRows>) => post({ type: 'tree', ...tree }));
  const sendTree = () => {
    const body = document.querySelector('body');
    if (!treeOpen || !body) return;
    treePost.send(
      treeRows<Element>(body, treeOpen, {
        // `display: contents` has no box of its own, what is in it has.
        visible: (el) => el.getClientRects().length > 0 || getComputedStyle(el).display === 'contents',
        component: (el) => rootComponent(fiberOf(el)) ?? el.getAttribute('data-component'),
        ownText: (el) => Array.from(el.childNodes).some((n) => n.nodeType === 3 && !!n.nodeValue?.trim()),
        path: (el) => cssPath(el, unique),
        childrenOf: (el) => Array.from(el.children),
      }),
    );
  };
  const treeSoon = throttle(safe(sendTree), TREE_MS);

  const changed = () => {
    scheduleDraw();
    if (anchors.length > 0) anchorsSoon();
  };

  // The page's own changes move what the layer shows; the layer's re-attaching is the agent's own and is ignored.
  const ownRecord = (record: MutationRecord) => {
    const host = layer?.host;
    if (!host) return false;
    if (record.target === host) return true;
    const nodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
    return record.type === 'childList' && nodes.length > 0 && nodes.every((n) => n === host);
  };
  function watch() {
    if (observer) return;
    observer = new MutationObserver(
      safe((records: MutationRecord[]) => {
        attach();
        if (records.every(ownRecord)) return;
        changed();
        if (treeOpen) treeSoon();
        if (edited) lookSoon();
      }),
    );
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
  }
  // The page is watched only while something is shown or tracked.
  const rewatch = () => {
    if (hovered || selected.length > 0 || anchors.length > 0 || treeOpen) watch();
    else if (observer) {
      observer.disconnect();
      observer = null;
    }
  };

  // ---- Captures.

  // The page's web fonts, inlined once and reused while its style sheets and fonts stay the same.
  const fontEmbed = (): Promise<string | undefined> => {
    const key = `${document.styleSheets.length}:${document.fonts.size}`;
    if (!fontCss || fontCss.key !== key) {
      const css = getFontEmbedCSS(document.documentElement, { fetchRequestInit: OWN_READ }).catch(() => {
        fontCss = null;
        return undefined;
      });
      fontCss = { key, css };
    }
    return fontCss.css;
  };

  const capture = async (message: Extract<CanvasMessage, { type: 'capture' }>) => {
    const { requestId } = message;
    const fail = (reason: string) => post({ type: 'captureFailed', requestId, reason: clip(reason, 300) });
    try {
      if (document.querySelector(DOWN)) return fail("The dev server isn't answering.");
      await rest(pending);
      const host = layer?.host;
      const filter = (node: HTMLElement) => node !== host;
      let node: HTMLElement;
      let width: number;
      let height: number;
      let options: Parameters<typeof toSvg>[1];
      if (message.target.kind === 'element') {
        const el = query(message.target.path);
        if (!(el instanceof HTMLElement) && !(el instanceof SVGElement)) {
          return fail('The element is no longer on the page.');
        }
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const why = cannotCapture({
          width: rect.width,
          height: rect.height,
          display: style.display,
          visibility: style.visibility,
        });
        if (why) return fail(why);
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- html-to-image draws SVG elements too.
        node = el as HTMLElement;
        width = rect.width;
        height = rect.height;
        await settle(el, false);
        options = { filter, style: { margin: '0' } };
      } else {
        node = document.documentElement;
        width = node.clientWidth;
        height = node.clientHeight;
        await settle(node, true);
        // The whole document, moved up and left by the scroll so the image is what the viewport shows.
        options = {
          filter,
          width,
          height,
          backgroundColor: pageBackground(),
          style: { marginTop: `${-scrollY}px`, marginLeft: `${-scrollX}px` },
        };
      }
      const ratio = captureScale(width, height, message.ratio);
      // Only read where the computed style has no `cssText` (WebKit).
      options.includeStyleProperties = stylesOf(node);
      // An image is known by its whole address (`/_next/image?url=…`), and one that cannot be read is left blank.
      options.includeQueryParams = true;
      options.imagePlaceholder = BLANK;
      options.onImageErrorHandler = () => {};
      options.fetchRequestInit = OWN_READ;
      const render = () =>
        withProxiedReads(window, location.href, OWN_READ, async () => {
          options.fontEmbedCSS = await fontEmbed();
          return picture(await toSvg(node, options), ratio, options.backgroundColor);
        });
      const canvas = await withTimeout(render(), CAPTURE_MS, 'The page took more than 15 s to capture.');
      const url = canvas.toDataURL('image/png');
      const png = url.slice(url.indexOf(',') + 1);
      if (png.length > MAX_PNG) return fail('The capture is too large.');
      post({ type: 'captured', requestId, png, width: canvas.width, height: canvas.height });
    } catch (error) {
      fail(errorText(error, 'The page could not be drawn.'));
    }
  };

  // ---- What the canvas asks.

  const select = (el: Element | null, additive: boolean) => {
    const facts = el ? describe(el) : null;
    if (!el) {
      if (!additive) selected = [];
    } else {
      const entry = { el, label: facts ? labelText(facts) : el.tagName.toLowerCase() };
      if (!additive) selected = [entry];
      else if (!selected.some((s) => s.el === el)) selected = [...selected, entry].slice(-MAX_SELECTED);
    }
    const trail: string[] = [];
    for (let up = el?.parentElement; up && up !== document.body && trail.length < 100; up = up.parentElement) {
      trail.unshift(cssPath(up, unique));
    }
    post({ type: 'selected', facts, additive, trail });
    draw();
  };

  // Scrolls an element out of view to the middle of what scrolls it. By hand: `scrollIntoView` may scroll the canvas too.
  const reveal = (el: Element) => {
    const out = (box: { top: number; bottom: number }) => {
      const r = el.getBoundingClientRect();
      return r.bottom <= box.top || r.top >= box.bottom ? (r.top + r.bottom - box.top - box.bottom) / 2 : 0;
    };
    for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
      if (up.scrollHeight <= up.clientHeight || !/auto|scroll/.test(getComputedStyle(up).overflowY)) continue;
      const by = out(up.getBoundingClientRect());
      if (by) up.scrollTop += by;
    }
    const by = out({ top: 0, bottom: innerHeight });
    if (by) scrollBy(0, by);
  };

  // ---- Changing an element by hand: how it looks, a change shown before it is written, and once it is.

  type Edited = { el: Element; place: number[]; path: string; preview: Preview | null; said: string };
  let edited: Edited | null = null;
  let keeping = 0;

  /** The inspected element, found again where it was when the page replaced it. */
  const editedElement = (): Element | null => {
    if (!edited) return null;
    if (!edited.el.isConnected) {
      const el = atPlace(document.documentElement, edited.place) ?? query(edited.path);
      if (!el || el.tagName !== edited.el.tagName) return null;
      edited = { ...edited, el, preview: null };
    }
    return edited.el;
  };

  const lookOf = (el: Element): ElementLook => {
    const sheets = [...Array.from(document.styleSheets), ...document.adoptedStyleSheets].flatMap((s) => {
      try {
        return [s.cssRules as ArrayLike<SheetRule>];
      } catch {
        return [];
      }
    });
    const classes = Array.from(el.classList).slice(0, 200);
    const is = (selector: string) => {
      try {
        return el.matches(selector);
      } catch {
        return false;
      }
    };
    const facts = readSheets(sheets, classes, is, (q) => matchMedia(q).matches);
    // A value of the theme as the page computes it, read off an element of the agent's own.
    const probe = document.createElement('div');
    css(probe, { all: 'initial', position: 'fixed', visibility: 'hidden', height: '0' });
    document.documentElement.appendChild(probe);
    const theme: ElementLook['theme'] = { spacing: null, text: {}, radius: {}, colors: {} };
    try {
      const computed = getComputedStyle(probe);
      for (const name of facts.theme) {
        probe.style.width = `calc(var(--${name}) * 1)`;
        const size = parseFloat(computed.width);
        if (!Number.isFinite(size) || size > 10_000) continue;
        if (name === 'spacing') theme.spacing = size || null;
        else if (name.startsWith('text-')) theme.text[name.slice(5)] = size;
        else theme.radius[name.slice(7)] = size;
      }
      for (const [name, value] of Object.entries(facts.colors)) {
        probe.style.color = '';
        probe.style.color = value;
        if (probe.style.color) theme.colors[name] = computed.color;
      }
    } finally {
      probe.remove();
    }
    const computed = getComputedStyle(el);
    const trail: ElementLook['trail'] = [];
    for (let up: Element | null = el; up && up !== document.body && trail.length < 12; up = up.parentElement) {
      trail.push({ tag: up.tagName.toLowerCase(), classes: Array.from(up.classList).slice(0, 200) });
    }
    return {
      style: Object.fromEntries(LOOK_PROPERTIES.map((name) => [name, computed.getPropertyValue(name)])),
      classes,
      active: facts.active,
      trail,
      text: el.childElementCount === 0 ? textOf(el, 2000) : null,
      rootOf: rootOf(fiberOf(el)),
      mobileFirst: mobileFirst(),
      theme,
    };
  };

  // What its code decides of it: when that changes (an undo, an agent, the user's editor), the canvas is told again.
  const saying = (el: Element) => `${el.getAttribute('class') ?? ''}\n${el.childElementCount ? '' : el.textContent}`;
  const lookSoon = throttle(
    safe(() => {
      const el = editedElement();
      if (!edited || !el || edited.preview?.shown || saying(el) === edited.said) return;
      inspect(edited.path);
    }),
    LOOK_MS,
  );

  // How the page says its sizes apart, read once per page from the classes it has.
  let firstSeen: { url: string; is: boolean } | null = null;
  const mobileFirst = () => {
    if (firstSeen?.url !== lastUrl) {
      const tokens = function* () {
        for (const el of Array.from(document.querySelectorAll('[class]')).slice(0, 5000))
          yield* Array.from(el.classList);
      };
      firstSeen = { url: lastUrl, is: writtenMobileFirst(tokens()) };
    }
    return firstSeen.is;
  };

  const inspect = (path: string) => {
    const el = edited?.path === path ? editedElement() : query(path);
    if (edited && edited.el !== el) edited.preview?.clear();
    if (!el) {
      edited = null;
      return post({ type: 'inspected', path, look: null });
    }
    if (edited?.el !== el) edited = { el, place: placeOf(el), path, preview: null, said: '' };
    else edited.path = path;
    edited.said = saying(el);
    post({ type: 'inspected', path, look: lookOf(el) });
  };

  const preview = (style: Record<string, string> | null) => {
    keeping++;
    const el = editedElement();
    if (!edited || !(el instanceof HTMLElement || el instanceof SVGElement)) return;
    if (!style) edited.preview?.clear();
    else {
      edited.preview ??= new Preview(el);
      edited.preview.show(style);
    }
    draw();
  };

  // The dev server compiles the class, then the page takes it: the preview stays until what it shows is the page's own.
  const keep = async (classes: string[]) => {
    const turn = ++keeping;
    const wanted = edited?.preview?.values() ?? {};
    const until = performance.now() + KEEP_MS;
    let took = false;
    let came = 0;
    while (turn === keeping && performance.now() < until) {
      const el = editedElement();
      if (el && classes.every((c) => el.classList.contains(c))) {
        came ||= performance.now();
        const shown = edited?.preview;
        shown?.clear();
        took = still(el, (now) =>
          Object.entries(wanted).every(([name, value]) => now.getPropertyValue(name) === value),
        );
        // Its class is there but not its style yet, or not at all.
        if (took || performance.now() - came > STYLE_MS) break;
        shown?.show(wanted);
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    if (turn !== keeping) return;
    edited?.preview?.clear();
    post({ type: 'kept', took });
    const el = editedElement();
    if (el) select(el, false);
  };

  const handle = (message: CanvasMessage) => {
    switch (message.type) {
      case 'hover': {
        const el = at(message.x, message.y);
        if (el === hovered) return;
        hovered = el;
        post({ type: 'hovered', facts: el ? describe(el) : null });
        draw();
        return;
      }
      case 'clearHover':
        hovered = null;
        draw();
        return;
      case 'select':
        select(at(message.x, message.y), message.additive);
        return;
      case 'selectPath': {
        const el = query(message.path);
        if (el) reveal(el);
        select(el, false);
        return;
      }
      case 'inspect':
        return inspect(message.path);
      case 'preview':
        return preview(message.style);
      case 'keep':
        void keep(message.classes);
        return;
      case 'hoverPath':
        hovered = query(message.path);
        draw();
        return;
      case 'tree':
        treeOpen = message.open && new Set(message.open);
        treePost.reset();
        sendTree();
        return;
      case 'clearSelection':
        selected = [];
        draw();
        return;
      case 'zoom':
        zoom = message.zoom;
        draw();
        return;
      case 'mode':
        mode = message.mode;
        draw();
        return;
      case 'track':
        anchors = message.anchors;
        // A new list (or the canvas asking again after a page loaded): its rects are sent whatever they are.
        anchorPost.reset();
        if (anchors.length > 0) {
          watch();
          sendAnchors();
        }
        return;
      case 'capture':
        void capture(message);
        return;
    }
  };

  addEventListener(
    'message',
    safe((event: MessageEvent) => {
      if (event.source !== parent || !isAllowed(event.origin, parents, own)) return;
      const message = parseCanvasMessage(event.data);
      if (!message || message.frameId !== frameId) return;
      verified ??= event.origin;
      handle(message);
      rewatch();
    }),
  );

  // ---- What the agent tells the canvas by itself.

  const hello = () => {
    lastUrl = here();
    if (document.querySelector(DOWN)) return post({ type: 'down' });
    saidReact = hasReact();
    post({ type: 'ready', url: lastUrl, title: clip(document.title, 300), react: saidReact });
    lookShown();
  };
  // Looked for until it is there: an app that draws itself in the browser is an empty page at first.
  let looking = false;
  const lookShown = () => {
    if (looking) return;
    looking = true;
    const look = safe(() => {
      if (!drawsSomething()) {
        setTimeout(look, SHOWN_STEP_MS);
        return;
      }
      void rest(pending, APPEARED).then(() => {
        looking = false;
        post({ type: 'shown' });
      });
    });
    look();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', safe(hello), { once: true });
  else hello();
  // A React app that mounts after the document is parsed is only seen once the page has loaded.
  addEventListener(
    'load',
    safe(() => {
      if (!saidReact && !document.querySelector(DOWN) && hasReact()) hello();
    }),
    { once: true },
  );
  addEventListener(
    'pageshow',
    safe((event: PageTransitionEvent) => {
      if (event.persisted) hello();
    }),
  );

  const navigated = () => {
    const url = here();
    if (url === lastUrl) return;
    lastUrl = url;
    hovered = null;
    selected = selected.filter((s) => s.el.isConnected);
    post({ type: 'navigated', url });
    rewatch();
    changed();
  };
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = history[name];
    history[name] = function (this: History, ...args: Parameters<History['pushState']>) {
      Reflect.apply(original, this, args);
      safe(navigated)();
    };
  }
  addEventListener('popstate', safe(navigated));
  addEventListener('hashchange', safe(navigated));

  const scrolled = safe(() => {
    if (scrollX !== lastScroll.x || scrollY !== lastScroll.y) {
      lastScroll = { x: scrollX, y: scrollY };
      post({ type: 'scroll', x: scrollX, y: scrollY });
    }
  });
  let scrollQueued = false;
  const onScroll = safe(() => {
    changed();
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      scrolled();
    });
  });
  addEventListener('scroll', onScroll, { capture: true, passive: true });
  addEventListener('resize', onScroll, { passive: true });

  const report = (message: string) => {
    const text = clip(message, 300);
    const now = Date.now();
    if (text === lastError.message && now - lastError.at < 1000) return;
    lastError = { message: text, at: now };
    post({ type: 'error', message: text });
  };
  addEventListener(
    'error',
    safe((event: ErrorEvent) => report(event.message || 'Script error.')),
  );
  addEventListener(
    'unhandledrejection',
    safe((event: PromiseRejectionEvent) => report(errorText(event.reason, 'A promise was rejected.'))),
  );

  // Escape inside a frame (interact mode) is meant for the canvas; the page still gets it.
  addEventListener(
    'keydown',
    safe((event: KeyboardEvent) => {
      if (event.key === 'Escape') post({ type: 'key', key: 'Escape' });
    }),
    true,
  );
}

safe(start)();
