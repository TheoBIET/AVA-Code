// What the canvas shows besides the pages themselves: its colour, the frames' title rows, the zoom steps, where a
// frame or a section drawn with a tool goes, and the server bar's words. Pure, no DOM.
import { type Point, type Rect, unionRect } from './geometry';
import {
  type Background,
  BACKGROUNDS,
  type Change,
  type Frame,
  type NewFrame,
  type Page,
  PRESETS,
  type PresetId,
  type Section,
  type ServerStatus,
} from './types';

/** A custom canvas colour: `#rrggbb`, as Rust accepts it. */
export function isHexColor(value: string): value is `#${string}` {
  return /^#[0-9a-f]{6}$/i.test(value);
}

/** What paints the canvas area (never a frame: a frame's box is the browser's white). */
export function canvasColor(background: Background): string {
  if (background === 'auto') return 'var(--color-window)';
  if (background === 'light' || background === 'dark') return BACKGROUNDS[background];
  return isHexColor(background) ? background : 'var(--color-window)';
}

/** Ink for the labels drawn on the canvas: its text, quieter text, the sections' hairline and fill. */
export type CanvasInk = { scheme: 'light' | 'dark' | 'auto'; text: string; muted: string; line: string; fill: string };

// The theme's own light and dark ink (DESIGN.md › Tokens), for a canvas whose colour does not follow the theme.
const LIGHT_INK: CanvasInk = {
  scheme: 'light',
  text: '#16171a',
  muted: '#55565e',
  line: 'rgb(22 23 26 / 0.14)',
  fill: 'rgb(22 23 26 / 0.035)',
};
const DARK_INK: CanvasInk = {
  scheme: 'dark',
  text: '#ececef',
  muted: '#a2a3ac',
  line: 'rgb(255 255 255 / 0.14)',
  fill: 'rgb(255 255 255 / 0.035)',
};
const AUTO_INK: CanvasInk = {
  scheme: 'auto',
  text: 'var(--color-foreground)',
  muted: 'var(--color-muted)',
  line: 'var(--color-border-strong)',
  fill: 'color-mix(in oklab, var(--color-foreground) 3.5%, transparent)',
};

/** The relative luminance of `#rrggbb` (WCAG). */
function luminance(hex: string): number {
  const channel = (at: number) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/**
 * DESIGN.md's "Accent as text", light and dark: the canvas's own colour may differ from the app's theme, so these are
 * not read from `--color-accent-text`. Change them with the token.
 */
export const ACCENT_TEXT = { light: '#4b50d4', dark: '#a3a7ff' } as const;

/** The ink that reads on the canvas's colour: the theme's own on Auto, else dark on a light colour and light on a dark. */
export function canvasInk(background: Background): CanvasInk {
  const color = canvasColor(background);
  if (!isHexColor(color)) return AUTO_INK;
  // Where dark and light text have the same contrast.
  return luminance(color) > 0.179 ? LIGHT_INK : DARK_INK;
}

/** The badge of a frame's title row: a variant is never merged; anything else is a route of the app. */
export function frameBadge(frame: Frame): string {
  return frame.variant ? `Variant ${frame.variant} · not for main` : 'Live route';
}

/** A frame's viewport size, with its preset's name when it is one: "Desktop · 1440 × 900". */
export function frameSize(frame: Frame): string {
  const width = Math.round(frame.width);
  const height = Math.round(frame.height);
  const preset = Object.values(PRESETS).find((p) => p.width === width && p.height === height);
  return preset ? `${preset.name} · ${width} × ${height}` : `${width} × ${height}`;
}

/** What a frame says once its page is not the app's (a link to another site was followed). */
export function leftMessage(host: string | null): string {
  return `This frame left the app (${host ?? 'another site'})`;
}

/** Rust's file-name slug (`media.rs`): letters, digits and `_`, anything else a `-`, at most 40, trimmed. */
function slug(text: string, fallback: string): string {
  const out = [...text]
    .map((c) => (/[A-Za-z0-9_]/.test(c) ? c : '-'))
    .slice(0, 40)
    .join('')
    .replace(/^-+|-+$/g, '');
  return out || fallback;
}

/** Where a frame's last capture is kept, below the root (`media::save_thumbnail`). */
export function thumbPath(frameId: string): string {
  return `.ava/design/captures/thumb-${slug(frameId, 'frame')}.png`;
}

/** The zooms ⌘+ and ⌘− step through. */
export const ZOOM_STEPS = [0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];

/** The next zoom step in or out of `zoom`; the ends stay where they are. */
export function stepZoom(zoom: number, direction: 'in' | 'out'): number {
  const first = ZOOM_STEPS[0] ?? zoom;
  const last = ZOOM_STEPS[ZOOM_STEPS.length - 1] ?? zoom;
  if (direction === 'in') return ZOOM_STEPS.find((z) => z > zoom + 1e-3) ?? last;
  return [...ZOOM_STEPS].reverse().find((z) => z < zoom - 1e-3) ?? first;
}

export function zoomLabel(zoom: number): string {
  return `${Math.round(zoom * 100)}%`;
}

/** Everything drawn on a page, hidden items aside; null for an empty page. */
export function pageBounds(page: Page): Rect | null {
  return unionRect([...page.sections, ...page.frames, ...page.images].filter((item) => !item.hidden));
}

/** The visible section under a world point, the top-most (last drawn) first. */
export function sectionAt(page: Page, at: Point): Section | null {
  for (let i = page.sections.length - 1; i >= 0; i--) {
    const s = page.sections[i];
    if (!s || s.hidden) continue;
    if (at.x >= s.x && at.x <= s.x + s.width && at.y >= s.y && at.y <= s.y + s.height) return s;
  }
  return null;
}

/** A frame placed by a click of the frame tool: the toolbar's preset (and its twin) at the point, in its section. */
export function clickFrame(page: Page, preset: PresetId, at: Point): NewFrame {
  const section = sectionAt(page, at);
  return {
    page: page.id,
    url: '/',
    name: PRESETS[preset].name,
    preset,
    x: Math.round(at.x),
    y: Math.round(at.y),
    ...(section ? { section: section.id } : {}),
  };
}

const clampSize = (n: number) => Math.min(4096, Math.max(200, Math.round(n)));

/** A frame drawn by dragging the frame tool: free-size, without a twin, within Rust's 200–4096. */
export function drawFrame(page: Page, rect: Rect): NewFrame {
  const at = { x: Math.round(rect.x), y: Math.round(rect.y) };
  const section = sectionAt(page, at);
  return {
    page: page.id,
    url: '/',
    name: 'Frame',
    width: clampSize(rect.width),
    height: clampSize(rect.height),
    twin: 'none',
    ...at,
    ...(section ? { section: section.id } : {}),
  };
}

/** Under this, a drag of the section tool is a click: a section of the default size. */
const MIN_SECTION = 40;
const DEFAULT_SECTION = { width: 1200, height: 800 };

/** The section the section tool draws (or places, for a click). */
export function sectionChange(page: Page, rect: Rect, id: string): Change {
  const small = rect.width < MIN_SECTION || rect.height < MIN_SECTION;
  return {
    op: 'addSection',
    page: page.id,
    section: {
      id,
      name: `Section ${page.sections.length + 1}`,
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: small ? DEFAULT_SECTION.width : Math.round(rect.width),
      height: small ? DEFAULT_SECTION.height : Math.round(rect.height),
    },
  };
}

export type Tone = 'success' | 'warning' | 'danger' | 'faint';

/** The server bar's word for the server's state, and its colour. */
export function serverLabel(server: ServerStatus | null): { text: string; tone: Tone } {
  if (!server) return { text: 'No dev server', tone: 'faint' };
  switch (server.state) {
    case 'running':
      return { text: 'Running', tone: 'success' };
    case 'starting':
      return { text: 'Starting…', tone: 'warning' };
    case 'stopped':
      return { text: 'Stopped', tone: 'faint' };
    case 'exited':
      if (server.error) return { text: server.error, tone: 'danger' };
      return { text: server.exitCode === null ? 'Exited' : `Exited with code ${server.exitCode}`, tone: 'danger' };
  }
}
