import { useEffect, useSyncExternalStore } from 'react';

import { api } from './api';

/**
 * The app icons to pick from in Settings › Appearance: AVA's mark (`public/logo.svg`) on other grounds. `ground` is a
 * top-to-bottom gradient; `mark` the caret's colour, `bar` the cursor's.
 */
export const CLASSIC_ICONS = [
  { id: 'default', name: 'AVA', ground: ['#1c1d22', '#16171b'], mark: '#f4f4f5', bar: '#5e6ad2' },
  { id: 'light', name: 'Paper', ground: ['#ffffff', '#ececef'], mark: '#16171b', bar: '#5e6ad2' },
  { id: 'indigo', name: 'Indigo', ground: ['#7681e4', '#4c56bd'], mark: '#ffffff', bar: '#ffffff' },
  { id: 'midnight', name: 'Midnight', ground: ['#22284a', '#0b0c16'], mark: '#c9cdff', bar: '#7f89ff' },
  { id: 'mint', name: 'Mint', ground: ['#19b48c', '#0b7a5f'], mark: '#ffffff', bar: '#c8f5e6' },
  { id: 'ember', name: 'Ember', ground: ['#e88a68', '#b6502e'], mark: '#ffffff', bar: '#ffe2d4' },
  { id: 'sunrise', name: 'Sunrise', ground: ['#f7c46c', '#e2655a'], mark: '#2a1712', bar: '#ffffff' },
  { id: 'graphite', name: 'Graphite', ground: ['#45464c', '#232428'], mark: '#e4e4e7', bar: '#a1a1aa' },
] as const;

const GALLERY = [
  ['aurora', 'Aurora'],
  ['liquid-glass', 'Liquid glass'],
  ['frosted-iris', 'Frosted iris'],
  ['holographic', 'Holographic'],
  ['aluminium', 'Aluminium'],
  ['carbon', 'Carbon'],
  ['marble', 'Marble'],
  ['paper-grain', 'Paper grain'],
  ['blueprint', 'Blueprint'],
  ['phosphor', 'Phosphor'],
  ['synthwave', 'Synthwave'],
  ['vice-city', 'Vice City'],
  ['deep-ocean', 'Deep ocean'],
  ['forest', 'Forest'],
  ['desert', 'Desert dune'],
  ['nebula', 'Nebula'],
  ['lava', 'Lava'],
  ['ice', 'Ice'],
  ['sakura', 'Sakura'],
  ['matcha', 'Matcha'],
  ['retro-mac', 'Retro Mac'],
  ['pixel', 'Pixel art'],
  ['origami', 'Origami'],
  ['chrome', 'Chrome'],
] as const;

export const GALLERY_ICONS = GALLERY.map(([id, name]) => ({
  id,
  name,
  ground: ['#000000', '#000000'],
  mark: '#ffffff',
  bar: '#ffffff',
  image: `/app-icons/${id}.webp`,
}));

export const APP_ICONS = [...CLASSIC_ICONS, ...GALLERY_ICONS] as const;

/** One of the icons above, or `bg:<id>`: a ground generated with Codex, AVA's mark in white over it. */
export type AppIconId = (typeof APP_ICONS)[number]['id'] | `bg:${string}`;

export type AppIcon = { id: string; ground: readonly string[]; mark: string; bar: string; image?: string };

/** AVA the character, put together in Settings › Appearance from the parts in `assets/ava-icon` (see `avaIcon.ts`). */
export type AvaRecipe = { background: string; body: string; eyes: string; accessories: string[] };

/** What `appIcon` holds in settings.json: one of the icons above, a preset of AVA's kit (its id), or an AVA recipe. */
export type AppIconChoice = string | AvaRecipe;

export const BACKGROUND_PREFIX = 'bg:';

/** The icon for a generated ground: its image as the ground, a white mark. */
export function backgroundIcon(id: string, url: string): AppIcon {
  return {
    id: `${BACKGROUND_PREFIX}${id}`,
    ground: ['#000000', '#000000'],
    mark: '#ffffff',
    bar: '#ffffff',
    image: url,
  };
}

/** The generated grounds, as last listed: what `applyAppIcon` and the Home button draw a `bg:` icon from. */
let backgrounds = new Map<string, string>();
const listeners = new Set<() => void>();
/** Whether the grounds were asked for once, so the Home button can show a `bg:` icon at launch. */
let listed = false;

export function rememberBackgrounds(list: { id: string; url: string }[]) {
  listed = true;
  backgrounds = new Map(list.map((b) => [`${BACKGROUND_PREFIX}${b.id}`, b.url]));
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The icon an id names: one of `APP_ICONS` (some carry an image ground) or a generated ground; the default else. */
export function resolveAppIcon(id: string): AppIcon {
  const image = backgrounds.get(id);
  if (image) return backgroundIcon(id.slice(BACKGROUND_PREFIX.length), image);
  return APP_ICONS.find((i) => i.id === id) ?? APP_ICONS[0];
}

/** The icon a choice names, drawn again once the generated grounds are known; an AVA icon gives the default here. */
export function useResolvedAppIcon(choice: AppIconChoice): AppIcon {
  const id = typeof choice === 'string' ? choice : 'default';
  useGeneratedGrounds(id.startsWith(BACKGROUND_PREFIX));
  return resolveAppIcon(id);
}

/** Follows the generated grounds, listed once at first use when `needed`. */
export function useGeneratedGrounds(needed: boolean) {
  useSyncExternalStore(subscribe, () => backgrounds);
  useEffect(() => {
    if (listed || !needed) return;
    listed = true;
    void api.iconBackgrounds().then(rememberBackgrounds, () => {});
  }, [needed]);
}

/** A picture to use as a ground: a gallery icon's or a generated one (`bg:<id>`), if known. */
export function groundImage(id: string): string | undefined {
  if (id.startsWith(BACKGROUND_PREFIX)) return backgrounds.get(id);
  return GALLERY_ICONS.find((i) => i.id === id)?.image;
}

/** The generated grounds' ids (`bg:<id>`), as last listed. */
export function generatedGroundIds(): string[] {
  return [...backgrounds.keys()];
}

/** Lists the generated grounds again, so a `bg:` ground not yet known can be drawn (at launch, say). */
export async function loadGeneratedGrounds() {
  try {
    rememberBackgrounds(await api.iconBackgrounds());
  } catch {
    // Drawn without it.
  }
}

/**
 * The icon as an SVG on the macOS icon grid: an 824 rounded square with a 100 margin, as `public/logo.svg`. A plain
 * macOS app icon, not a squircle: squircles are AVA's own shape inside the app.
 */
export function appIconSvg(icon: AppIcon, markOnly = false): string {
  const [top, bottom] = icon.ground;
  // A light ground needs a dark edge to stand out on a light Dock or settings page.
  const edge = icon.id === 'light' ? '#000000' : '#ffffff';
  // A generated ground: the image, cut to the shape, with a soft shadow under the mark so it reads on any picture.
  let ground = '';
  if (!markOnly) {
    ground = icon.image
      ? `<clipPath id="c"><rect x="100" y="100" width="824" height="824" rx="185"/></clipPath>
<image href="${icon.image}" x="100" y="100" width="824" height="824" preserveAspectRatio="xMidYMid slice" clip-path="url(#c)"/>`
      : `<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#g)"/>`;
  }
  const shadow = icon.image ? ' filter="url(#s)"' : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>
<filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="18" flood-color="#000" flood-opacity="0.35"/></filter></defs>
${ground}
<rect x="100.5" y="100.5" width="823" height="823" rx="184.5" fill="none" stroke="${edge}" stroke-opacity="${icon.id === 'light' ? 0.14 : 0.1}"/>
<g${shadow}><path d="M322 704 L512 300 L702 704" fill="none" stroke="${icon.mark}" stroke-width="72" stroke-linecap="round" stroke-linejoin="round"/>
<rect x="436" y="560" width="152" height="60" rx="14" fill="${icon.bar}"/></g>
</svg>`;
}

export function appIconUrl(icon: AppIcon, markOnly = false): string {
  return `data:image/svg+xml,${encodeURIComponent(appIconSvg(icon, markOnly))}`;
}

/** Draws a picture over the canvas's macOS icon square, cropped to a square and cut to `shape`. */
export async function drawGround(context: CanvasRenderingContext2D, url: string, shape: Path2D) {
  const ground = new Image();
  ground.src = url;
  await ground.decode();
  const side = Math.min(ground.naturalWidth, ground.naturalHeight) || 1;
  context.save();
  context.clip(shape);
  context.drawImage(
    ground,
    (ground.naturalWidth - side) / 2,
    (ground.naturalHeight - side) / 2,
    side,
    side,
    100,
    100,
    824,
    824,
  );
  context.restore();
}

/** A 1024 px canvas: `draw` paints on it, the result comes back as base64 PNG, what the Dock takes. */
export async function canvasPng(draw: (context: CanvasRenderingContext2D) => Promise<void>): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const context = canvas.getContext('2d');
  if (!context) return '';
  await draw(context);
  return canvas.toDataURL('image/png').split(',')[1] ?? '';
}

/** Draws an SVG (a data URL) over the whole canvas. */
export async function drawSvg(context: CanvasRenderingContext2D, url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  context.drawImage(image, 0, 0, 1024, 1024);
}

/** The icon drawn at 1024 px, as base64 PNG. */
function png(icon: AppIcon): Promise<string> {
  return canvasPng(async (context) => {
    // A generated ground is drawn here, not inside the SVG: an SVG with an image in it can taint the canvas.
    if (icon.image) {
      const square = new Path2D();
      square.roundRect(100, 100, 824, 824, 185);
      await drawGround(context, icon.image, square);
    }
    await drawSvg(context, appIconUrl(icon, !!icon.image));
  });
}

let applied = 'default';
/** The icon last asked for: shown, or on its way. */
let wanted = 'default';

/**
 * Shows an icon in the Dock: `draw` makes its PNG, null puts back the app bundle's own. `key` names the icon, so the
 * one shown or being drawn is not drawn again.
 */
export async function showInDock(key: string, draw: () => Promise<string | null>) {
  if (key === wanted) return;
  wanted = key;
  try {
    const data = await draw();
    // A slower image decode must not replace a more recently picked icon.
    if (key !== wanted) return;
    await api.setAppIcon(data);
    applied = key;
  } catch (e) {
    if (key === wanted) wanted = applied;
    console.warn('app icon', e);
  }
}

/** Shows one of `APP_ICONS` or a generated ground in the Dock; the default is the app bundle's own icon. */
export function applyAppIcon(id: string) {
  return showInDock(id, async () => {
    if (id.startsWith(BACKGROUND_PREFIX) && !backgrounds.has(id)) await loadGeneratedGrounds();
    const icon = resolveAppIcon(id);
    return icon.id === 'default' ? null : png(icon);
  });
}
