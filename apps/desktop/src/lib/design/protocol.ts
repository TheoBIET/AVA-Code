// The postMessage protocol between the design canvas and the frame agent, the script the proxy injects into every
// page. Both sides validate every inbound message by hand: a page can post anything, to anyone.

export const PROTOCOL = 'ava-frame/1';
export const FRAME_NAME_PREFIX = 'ava-frame:';

export type FrameRect = { x: number; y: number; width: number; height: number };

export type ElementFacts = {
  path: string;
  tag: string;
  component: string | null;
  owners: string[];
  source: string | null;
  text: string | null;
  /** Relative to the frame's viewport. */
  rect: FrameRect;
  /** Relative to the document. */
  docRect: FrameRect;
  classes: string[];
  layout: {
    display: string;
    position: string;
    flexDirection: string;
    gap: string;
    padding: string;
    margin: string;
    gridTemplateColumns: string;
    justifyContent: string;
    alignItems: string;
  };
  attributes: Record<string, string>;
};

/** An element of the page in the layers: its place (`depth`), and whether it has others in it and shows them. */
export type TreeRow = {
  path: string;
  tag: string;
  component: string | null;
  /** What names it when no component does: its text, or what it says it is (`alt`, `aria-label`). */
  text: string | null;
  depth: number;
  parent: boolean;
  open: boolean;
};

/** What changing an element by hand starts from: how it looks, where it is, and the theme of its page. */
export type ElementLook = {
  /** Computed values, by CSS property (`LOOK_PROPERTIES`). */
  style: Record<string, string>;
  classes: string[];
  /** The classes that apply at the frame's size. */
  active: string[];
  /** The element and those it is in, outwards. */
  trail: { tag: string; classes: string[] }[];
  /** Its whole text, when it has only text in it. */
  text: string | null;
  /** How many of its components, the nearest first, it is the outermost element of (`rootOf`). */
  rootOf: number;
  /** The page says its larger sizes apart (`md:`), not its smaller ones (`max-md:`): its base classes are the phone's. */
  mobileFirst: boolean;
  theme: {
    spacing: number | null;
    text: Record<string, number>;
    radius: Record<string, number>;
    colors: Record<string, string>;
  };
};

export const LOOK_PROPERTIES = [
  'display',
  'flex-direction',
  'justify-content',
  'align-items',
  'column-gap',
  'row-gap',
  'grid-template-columns',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'width',
  'height',
  'font-size',
  'font-weight',
  'text-align',
  'color',
  'background-color',
  'border-top-left-radius',
] as const;

export type CaptureTarget = { kind: 'frame' } | { kind: 'element'; path: string };

export type CanvasMessage = { protocol: typeof PROTOCOL; frameId: string } & (
  | { type: 'hover'; x: number; y: number }
  | { type: 'clearHover' }
  | { type: 'select'; x: number; y: number; additive: boolean }
  | { type: 'selectPath'; path: string }
  | { type: 'hoverPath'; path: string }
  /** Tell the page's elements (`tree`), those at these paths open, now and as they change; null: stop. */
  | { type: 'tree'; open: string[] | null }
  /** Tell how this element looks (`inspected`). */
  | { type: 'inspect'; path: string }
  /** Show the inspected element with these styles, not written anywhere; null: as the page has it. */
  | { type: 'preview'; style: Record<string, string> | null }
  /** The previewed change is written: let go of the preview once the page shows it by itself (`kept`). */
  | { type: 'keep'; classes: string[] }
  | { type: 'clearSelection' }
  | { type: 'zoom'; zoom: number }
  | { type: 'mode'; mode: 'select' | 'interact' | 'comment' }
  | { type: 'track'; anchors: { id: string; path: string }[] }
  | { type: 'capture'; requestId: string; target: CaptureTarget; ratio: number }
);

export type FrameMessage = { protocol: typeof PROTOCOL; frameId: string } & (
  | { type: 'ready'; url: string; title: string; react: boolean }
  /** The page draws something, and has come to rest (or takes long to): the canvas's cover can go. */
  | { type: 'shown' }
  /** Said instead of `ready` by the proxy's "The dev server isn't answering" page. */
  | { type: 'down' }
  | { type: 'hovered'; facts: ElementFacts | null }
  /** `trail`: the paths of the elements it is in, outermost first. */
  | { type: 'selected'; facts: ElementFacts | null; additive: boolean; trail: string[] }
  | { type: 'inspected'; path: string; look: ElementLook | null }
  /** The page has the written change, or (`took` false) it came and something else in the page wins over it. */
  | { type: 'kept'; took: boolean }
  /** `cut`: there are more than it tells. */
  | { type: 'tree'; rows: TreeRow[]; cut: boolean }
  | { type: 'scroll'; x: number; y: number }
  | { type: 'anchors'; rects: Record<string, FrameRect | null> }
  | { type: 'navigated'; url: string }
  /** Of an installed app: how its page fills the screen (its metas). */
  | { type: 'fit'; cover: boolean; translucent: boolean }
  | { type: 'error'; message: string }
  | { type: 'captured'; requestId: string; png: string; width: number; height: number }
  | { type: 'captureFailed'; requestId: string; reason: string }
  | { type: 'key'; key: 'Escape' }
);

type Obj = Record<string, unknown>;

const MAX_OWNERS = 6;
const MAX_ANCHORS = 500;
const MAX_ATTRIBUTES = 64;
const MAX_ATTRIBUTE_VALUE = 1000;
const MAX_TEXT = 2000;
const MAX_PNG = 25_000_000;
const MAX_TREE = 1000;
const MAX_TRAIL = 100;
const MAX_THEME = 300;
export const MAX_OPEN = 1000;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const isNum = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isStr = (value: unknown): value is string => typeof value === 'string';
const isBool = (value: unknown): value is boolean => typeof value === 'boolean';

// Each reader returns a fresh, clean value or undefined when the input is not acceptable. Nothing from the page is
// handed on as is: only known fields are copied.

function readStrings(value: unknown, max: number): string[] | undefined {
  if (!Array.isArray(value) || value.length > max) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (!isStr(item)) return undefined;
    out.push(item);
  }
  return out;
}

function readRect(value: unknown): FrameRect | undefined {
  if (!isObj(value) || !isNum(value.x) || !isNum(value.y) || !isNum(value.width) || !isNum(value.height)) {
    return undefined;
  }
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}

function readLayout(value: unknown): ElementFacts['layout'] | undefined {
  if (!isObj(value)) return undefined;
  const { display, position, flexDirection, gap, padding, margin, gridTemplateColumns, justifyContent, alignItems } =
    value;
  if (
    !isStr(display) ||
    !isStr(position) ||
    !isStr(flexDirection) ||
    !isStr(gap) ||
    !isStr(padding) ||
    !isStr(margin) ||
    !isStr(gridTemplateColumns) ||
    !isStr(justifyContent) ||
    !isStr(alignItems)
  ) {
    return undefined;
  }
  return { display, position, flexDirection, gap, padding, margin, gridTemplateColumns, justifyContent, alignItems };
}

function readAttributes(value: unknown): Record<string, string> | undefined {
  if (!isObj(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length > MAX_ATTRIBUTES) return undefined;
  const out: Record<string, string> = Object.create(null);
  for (const key of keys) {
    const item = value[key];
    if (!isStr(item) || item.length > MAX_ATTRIBUTE_VALUE) return undefined;
    if (!UNSAFE_KEYS.has(key)) out[key] = item;
  }
  return out;
}

function readFacts(value: unknown): ElementFacts | undefined {
  if (!isObj(value)) return undefined;
  const owners = readStrings(value.owners, MAX_OWNERS);
  const classes = readStrings(value.classes, 200);
  const rect = readRect(value.rect);
  const docRect = readRect(value.docRect);
  const layout = readLayout(value.layout);
  const attributes = readAttributes(value.attributes);
  const { path, tag, component, source, text } = value;
  if (!owners || !classes || !rect || !docRect || !layout || !attributes) return undefined;
  if (!isStr(path) || !isStr(tag)) return undefined;
  if (component !== null && !isStr(component)) return undefined;
  if (source !== null && !isStr(source)) return undefined;
  if (text !== null && (!isStr(text) || text.length > MAX_TEXT)) return undefined;
  return { path, tag, component, owners, source, text, rect, docRect, classes, layout, attributes };
}

/** `undefined` for an invalid value, `null` for an absent one, facts otherwise. */
function readFactsOrNull(value: unknown): ElementFacts | null | undefined {
  return value === null ? null : readFacts(value);
}

function readAnchors(value: unknown): { id: string; path: string }[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_ANCHORS) return undefined;
  const out: { id: string; path: string }[] = [];
  for (const item of value) {
    if (!isObj(item) || !isStr(item.id) || !isStr(item.path)) return undefined;
    out.push({ id: item.id, path: item.path });
  }
  return out;
}

function readRects(value: unknown): Record<string, FrameRect | null> | undefined {
  if (!isObj(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length > MAX_ANCHORS) return undefined;
  const out: Record<string, FrameRect | null> = Object.create(null);
  for (const key of keys) {
    const item = value[key];
    const rect = item === null ? null : readRect(item);
    if (rect === undefined) return undefined;
    if (!UNSAFE_KEYS.has(key)) out[key] = rect;
  }
  return out;
}

function readNumbers(value: unknown): Record<string, number> | undefined {
  if (!isObj(value)) return undefined;
  const entries = Object.entries(value).filter(([key]) => !UNSAFE_KEYS.has(key));
  if (entries.length > MAX_THEME) return undefined;
  const out: Record<string, number> = {};
  for (const [key, n] of entries) {
    if (!isNum(n)) return undefined;
    out[key] = n;
  }
  return out;
}

/** CSS values by name, each on one line. */
function readStyles(value: unknown, max: number): Record<string, string> | undefined {
  if (!isObj(value)) return undefined;
  const entries = Object.entries(value).filter(([key]) => !UNSAFE_KEYS.has(key));
  if (entries.length > max) return undefined;
  const out: Record<string, string> = {};
  for (const [key, text] of entries) {
    if (!isStr(text) || text.length > MAX_ATTRIBUTE_VALUE) return undefined;
    out[key] = text;
  }
  return out;
}

function readLook(value: unknown): ElementLook | undefined {
  if (!isObj(value) || !isObj(value.theme) || !Array.isArray(value.trail) || value.trail.length > MAX_TRAIL) {
    return undefined;
  }
  const style = readStyles(value.style, LOOK_PROPERTIES.length);
  const classes = readStrings(value.classes, 200);
  const active = readStrings(value.active, 200);
  const { spacing } = value.theme;
  const text = readNumbers(value.theme.text);
  const radius = readNumbers(value.theme.radius);
  const colors = readStyles(value.theme.colors, MAX_THEME);
  if (!style || !classes || !active || !text || !radius || !colors) return undefined;
  if (spacing !== null && !isNum(spacing)) return undefined;
  if (value.text !== null && (!isStr(value.text) || value.text.length > MAX_TEXT)) return undefined;
  const trail: ElementLook['trail'] = [];
  for (const item of value.trail) {
    const of = isObj(item) ? readStrings(item.classes, 200) : undefined;
    if (!isObj(item) || !isStr(item.tag) || !of) return undefined;
    trail.push({ tag: item.tag, classes: of });
  }
  const mobileFirst = value.mobileFirst === true;
  const rootOf = isNum(value.rootOf) ? Math.max(0, Math.min(20, Math.floor(value.rootOf))) : 0;
  return {
    style,
    classes,
    active,
    trail,
    text: value.text,
    rootOf,
    mobileFirst,
    theme: { spacing, text, radius, colors },
  };
}

function readTree(value: unknown): TreeRow[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_TREE) return undefined;
  const out: TreeRow[] = [];
  for (const item of value) {
    if (!isObj(item)) return undefined;
    const { path, tag, component, text, depth, parent, open } = item;
    if (!isStr(path) || !isStr(tag) || !isBool(parent) || !isBool(open)) return undefined;
    if (component !== null && !isStr(component)) return undefined;
    if (text !== null && (!isStr(text) || text.length > MAX_TEXT)) return undefined;
    if (!isNum(depth) || !Number.isInteger(depth) || depth < 0) return undefined;
    out.push({ path, tag, component, text, depth, parent, open });
  }
  return out;
}

function readTarget(value: unknown): CaptureTarget | undefined {
  if (!isObj(value)) return undefined;
  if (value.kind === 'frame') return { kind: 'frame' };
  if (value.kind === 'element' && isStr(value.path)) return { kind: 'element', path: value.path };
  return undefined;
}

function envelope(data: unknown): { protocol: typeof PROTOCOL; frameId: string; m: Obj } | null {
  if (!isObj(data) || data.protocol !== PROTOCOL || !isStr(data.frameId) || data.frameId === '') return null;
  return { protocol: PROTOCOL, frameId: data.frameId, m: data };
}

function parseFrame(e: { protocol: typeof PROTOCOL; frameId: string; m: Obj }): FrameMessage | null {
  const { protocol, frameId, m } = e;
  switch (m.type) {
    case 'ready':
      if (isStr(m.url) && isStr(m.title) && isBool(m.react)) {
        return { protocol, frameId, type: 'ready', url: m.url, title: m.title, react: m.react };
      }
      return null;
    case 'down':
      return { protocol, frameId, type: 'down' };
    case 'hovered': {
      const facts = readFactsOrNull(m.facts);
      return facts === undefined ? null : { protocol, frameId, type: 'hovered', facts };
    }
    case 'selected': {
      const facts = readFactsOrNull(m.facts);
      const trail = readStrings(m.trail, MAX_TRAIL);
      return facts === undefined || !isBool(m.additive) || !trail
        ? null
        : { protocol, frameId, type: 'selected', facts, additive: m.additive, trail };
    }
    case 'tree': {
      const rows = readTree(m.rows);
      return rows && isBool(m.cut) ? { protocol, frameId, type: 'tree', rows, cut: m.cut } : null;
    }
    case 'scroll':
      return isNum(m.x) && isNum(m.y) ? { protocol, frameId, type: 'scroll', x: m.x, y: m.y } : null;
    case 'anchors': {
      const rects = readRects(m.rects);
      return rects ? { protocol, frameId, type: 'anchors', rects } : null;
    }
    case 'inspected': {
      const look = m.look === null ? null : readLook(m.look);
      return look === undefined || !isStr(m.path) ? null : { protocol, frameId, type: 'inspected', path: m.path, look };
    }
    case 'shown':
      return { protocol, frameId, type: 'shown' };
    case 'kept':
      return isBool(m.took) ? { protocol, frameId, type: 'kept', took: m.took } : null;
    case 'fit':
      return isBool(m.cover) && isBool(m.translucent)
        ? { protocol, frameId, type: 'fit', cover: m.cover, translucent: m.translucent }
        : null;
    case 'navigated':
      return isStr(m.url) ? { protocol, frameId, type: 'navigated', url: m.url } : null;
    case 'error':
      return isStr(m.message) ? { protocol, frameId, type: 'error', message: m.message } : null;
    case 'captured':
      if (isStr(m.requestId) && isStr(m.png) && m.png.length <= MAX_PNG && isNum(m.width) && isNum(m.height)) {
        return {
          protocol,
          frameId,
          type: 'captured',
          requestId: m.requestId,
          png: m.png,
          width: m.width,
          height: m.height,
        };
      }
      return null;
    case 'captureFailed':
      return isStr(m.requestId) && isStr(m.reason)
        ? { protocol, frameId, type: 'captureFailed', requestId: m.requestId, reason: m.reason }
        : null;
    case 'key':
      return m.key === 'Escape' ? { protocol, frameId, type: 'key', key: 'Escape' } : null;
    default:
      return null;
  }
}

function parseCanvas(e: { protocol: typeof PROTOCOL; frameId: string; m: Obj }): CanvasMessage | null {
  const { protocol, frameId, m } = e;
  switch (m.type) {
    case 'hover':
      return isNum(m.x) && isNum(m.y) ? { protocol, frameId, type: 'hover', x: m.x, y: m.y } : null;
    case 'clearHover':
      return { protocol, frameId, type: 'clearHover' };
    case 'clearSelection':
      return { protocol, frameId, type: 'clearSelection' };
    case 'select':
      return isNum(m.x) && isNum(m.y) && isBool(m.additive)
        ? { protocol, frameId, type: 'select', x: m.x, y: m.y, additive: m.additive }
        : null;
    case 'selectPath':
      return isStr(m.path) ? { protocol, frameId, type: 'selectPath', path: m.path } : null;
    case 'inspect':
      return isStr(m.path) ? { protocol, frameId, type: 'inspect', path: m.path } : null;
    case 'preview': {
      const style = m.style === null ? null : readStyles(m.style, MAX_ATTRIBUTES);
      return style === undefined ? null : { protocol, frameId, type: 'preview', style };
    }
    case 'keep': {
      const classes = readStrings(m.classes, 200);
      return classes ? { protocol, frameId, type: 'keep', classes } : null;
    }
    case 'hoverPath':
      return isStr(m.path) ? { protocol, frameId, type: 'hoverPath', path: m.path } : null;
    case 'tree': {
      const open = m.open === null ? null : readStrings(m.open, MAX_OPEN);
      return open === undefined ? null : { protocol, frameId, type: 'tree', open };
    }
    case 'zoom':
      return isNum(m.zoom) && m.zoom > 0 ? { protocol, frameId, type: 'zoom', zoom: m.zoom } : null;
    case 'mode':
      return m.mode === 'select' || m.mode === 'interact' || m.mode === 'comment'
        ? { protocol, frameId, type: 'mode', mode: m.mode }
        : null;
    case 'track': {
      const anchors = readAnchors(m.anchors);
      return anchors ? { protocol, frameId, type: 'track', anchors } : null;
    }
    case 'capture': {
      const target = readTarget(m.target);
      return isStr(m.requestId) && target && isNum(m.ratio) && m.ratio > 0
        ? { protocol, frameId, type: 'capture', requestId: m.requestId, target, ratio: m.ratio }
        : null;
    }
    default:
      return null;
  }
}

/** A message from a frame agent, rebuilt from its known fields, or null for anything else. */
export function parseFrameMessage(data: unknown): FrameMessage | null {
  try {
    const e = envelope(data);
    return e ? parseFrame(e) : null;
  } catch {
    return null;
  }
}

/** A message from the canvas to a frame agent, rebuilt from its known fields, or null for anything else. */
export function parseCanvasMessage(data: unknown): CanvasMessage | null {
  try {
    const e = envelope(data);
    return e ? parseCanvas(e) : null;
  } catch {
    return null;
  }
}

/** Ends the name of a frame shown as an installed app. */
const INSTALLED = '|installed';

/** The name an iframe carries so a frame agent knows which frame it is in, and how it is shown. */
export function frameName(frameId: string, installed = false): string {
  return FRAME_NAME_PREFIX + frameId + (installed ? INSTALLED : '');
}

export function installedFromName(name: string): boolean {
  return name.startsWith(FRAME_NAME_PREFIX) && name.endsWith(INSTALLED);
}

export function frameIdFromName(name: string): string | null {
  if (!name.startsWith(FRAME_NAME_PREFIX)) return null;
  const id = name.slice(FRAME_NAME_PREFIX.length, installedFromName(name) ? -INSTALLED.length : undefined);
  return id === '' ? null : id;
}
