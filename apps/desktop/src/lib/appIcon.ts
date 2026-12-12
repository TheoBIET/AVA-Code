import { useEffect, useSyncExternalStore } from 'react';

import { api } from './api';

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

/** Pictures to put AVA on, in Settings › Appearance: made once with an image model (docs/APP_ICON_GALLERY.md). */
export const GALLERY_ICONS = GALLERY.map(([id, name]) => ({ id, name, image: `/app-icons/${id}.webp` }));

/**
 * AVA the character, put together in Settings › Appearance from a kit's parts (see `avaIcon.ts`): the flat kit in
 * `assets/ava-icon`, or the 3D one in `assets/ava-icon-3d` when `style` says so.
 */
export type AvaRecipe = { style?: '3d'; background: string; body: string; eyes: string; accessories: string[] };

/**
 * What `appIcon` holds in settings.json: `default` (the designer's icon, the app's own), a preset of AVA's flat kit
 * (its id) or of the 3D one (`3d:<id>`), a gallery picture or a generated ground with the flat AVA on it (its id), or
 * an AVA recipe.
 */
export type AppIconChoice = string | AvaRecipe;

export const BACKGROUND_PREFIX = 'bg:';

/** The generated grounds, as last listed: what an AVA on a `bg:` ground is drawn from. */
let backgrounds = new Map<string, string>();
const listeners = new Set<() => void>();
/** Whether the grounds were asked for once, so an AVA on a `bg:` ground shows at launch. */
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
