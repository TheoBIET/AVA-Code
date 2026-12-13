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

export type CaptureTarget = { kind: 'frame' } | { kind: 'element'; path: string };

export type CanvasMessage = { protocol: typeof PROTOCOL; frameId: string } & (
  | { type: 'hover'; x: number; y: number }
  | { type: 'clearHover' }
  | { type: 'select'; x: number; y: number; additive: boolean }
  | { type: 'selectPath'; path: string }
  | { type: 'clearSelection' }
  | { type: 'zoom'; zoom: number }
  | { type: 'mode'; mode: 'select' | 'interact' | 'comment' }
  | { type: 'track'; anchors: { id: string; path: string }[] }
  | { type: 'capture'; requestId: string; target: CaptureTarget; ratio: number }
);

export type FrameMessage = { protocol: typeof PROTOCOL; frameId: string } & (
  | { type: 'ready'; url: string; title: string; react: boolean }
  | { type: 'hovered'; facts: ElementFacts | null }
  | { type: 'selected'; facts: ElementFacts | null; additive: boolean }
  | { type: 'scroll'; x: number; y: number }
  | { type: 'anchors'; rects: Record<string, FrameRect | null> }
  | { type: 'navigated'; url: string }
  | { type: 'error'; message: string }
  | { type: 'captured'; requestId: string; png: string; width: number; height: number }
  | { type: 'captureFailed'; requestId: string; reason: string }
  | { type: 'key'; key: 'Escape' }
);

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const isNum = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isStr = (value: unknown): value is string => typeof value === 'string';
const isBool = (value: unknown): value is boolean => typeof value === 'boolean';
const isStrArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isStr);

function isRect(value: unknown): value is FrameRect {
  return isObj(value) && isNum(value.x) && isNum(value.y) && isNum(value.width) && isNum(value.height);
}

const LAYOUT_KEYS = [
  'display',
  'position',
  'flexDirection',
  'gap',
  'padding',
  'margin',
  'gridTemplateColumns',
  'justifyContent',
  'alignItems',
] as const;

function isFacts(value: unknown): value is ElementFacts {
  if (!isObj(value)) return false;
  const { layout, attributes } = value;
  return (
    isStr(value.path) &&
    isStr(value.tag) &&
    (value.component === null || isStr(value.component)) &&
    isStrArray(value.owners) &&
    (value.source === null || isStr(value.source)) &&
    (value.text === null || isStr(value.text)) &&
    isRect(value.rect) &&
    isRect(value.docRect) &&
    isStrArray(value.classes) &&
    isObj(layout) &&
    LAYOUT_KEYS.every((key) => isStr(layout[key])) &&
    isObj(attributes) &&
    Object.values(attributes).every(isStr)
  );
}

function isFactsOrNull(value: unknown): value is ElementFacts | null {
  return value === null || isFacts(value);
}

function isTarget(value: unknown): value is CaptureTarget {
  if (!isObj(value)) return false;
  return value.kind === 'frame' || (value.kind === 'element' && isStr(value.path));
}

function isAnchors(value: unknown): value is { id: string; path: string }[] {
  return Array.isArray(value) && value.every((a) => isObj(a) && isStr(a.id) && isStr(a.path));
}

function isRects(value: unknown): value is Record<string, FrameRect | null> {
  return isObj(value) && Object.values(value).every((rect) => rect === null || isRect(rect));
}

function envelope(data: unknown): Obj | null {
  if (!isObj(data) || data.protocol !== PROTOCOL || !isStr(data.frameId) || data.frameId === '') return null;
  return data;
}

/** A message from a frame agent, or null for anything else (other protocols, other scripts, malformed shapes). */
export function parseFrameMessage(data: unknown): FrameMessage | null {
  const m = envelope(data);
  if (!m) return null;
  const ok = (() => {
    switch (m.type) {
      case 'ready':
        return isStr(m.url) && isStr(m.title) && isBool(m.react);
      case 'hovered':
        return isFactsOrNull(m.facts);
      case 'selected':
        return isFactsOrNull(m.facts) && isBool(m.additive);
      case 'scroll':
        return isNum(m.x) && isNum(m.y);
      case 'anchors':
        return isRects(m.rects);
      case 'navigated':
        return isStr(m.url);
      case 'error':
        return isStr(m.message);
      case 'captured':
        return isStr(m.requestId) && isStr(m.png) && isNum(m.width) && isNum(m.height);
      case 'captureFailed':
        return isStr(m.requestId) && isStr(m.reason);
      case 'key':
        return m.key === 'Escape';
      default:
        return false;
    }
  })();
  return ok ? (m as FrameMessage) : null;
}

/** A message from the canvas to a frame agent, or null for anything else. */
export function parseCanvasMessage(data: unknown): CanvasMessage | null {
  const m = envelope(data);
  if (!m) return null;
  const ok = (() => {
    switch (m.type) {
      case 'hover':
        return isNum(m.x) && isNum(m.y);
      case 'clearHover':
      case 'clearSelection':
        return true;
      case 'select':
        return isNum(m.x) && isNum(m.y) && isBool(m.additive);
      case 'selectPath':
        return isStr(m.path);
      case 'zoom':
        return isNum(m.zoom) && m.zoom > 0;
      case 'mode':
        return m.mode === 'select' || m.mode === 'interact' || m.mode === 'comment';
      case 'track':
        return isAnchors(m.anchors);
      case 'capture':
        return isStr(m.requestId) && isTarget(m.target) && isNum(m.ratio) && m.ratio > 0;
      default:
        return false;
    }
  })();
  return ok ? (m as CanvasMessage) : null;
}

/** The name an iframe carries so a frame agent knows which frame it is in. */
export function frameName(frameId: string): string {
  return FRAME_NAME_PREFIX + frameId;
}

export function frameIdFromName(name: string): string | null {
  if (!name.startsWith(FRAME_NAME_PREFIX)) return null;
  const id = name.slice(FRAME_NAME_PREFIX.length);
  return id === '' ? null : id;
}
