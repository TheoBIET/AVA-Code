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

/** The icon an id names, drawn again once the generated grounds are known (read once, at first use). */
export function useResolvedAppIcon(id: string): AppIcon {
  useSyncExternalStore(subscribe, () => backgrounds);
  useEffect(() => {
    if (listed || !id.startsWith(BACKGROUND_PREFIX)) return;
    listed = true;
    void api.iconBackgrounds().then(rememberBackgrounds, () => {});
  }, [id]);
  return resolveAppIcon(id);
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

/** The icon drawn at 1024 px, as base64 PNG: what the Dock takes. */
async function png(icon: AppIcon): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const context = canvas.getContext('2d');
  if (!context) return '';
  // A generated ground is drawn here, not inside the SVG: an SVG with an image in it can taint the canvas.
  if (icon.image) {
    const ground = new Image();
    ground.src = icon.image;
    await ground.decode();
    const side = Math.min(ground.naturalWidth, ground.naturalHeight) || 1;
    context.save();
    context.beginPath();
    context.roundRect(100, 100, 824, 824, 185);
    context.clip();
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
  const mark = new Image();
  mark.src = appIconUrl(icon, !!icon.image);
  await mark.decode();
  context.drawImage(mark, 0, 0, 1024, 1024);
  return canvas.toDataURL('image/png').split(',')[1] ?? '';
}

let applied: string = 'default';
let requested = 0;

/** Shows the icon in the Dock; the default is the app bundle's own icon. */
export async function applyAppIcon(id: string) {
  const request = ++requested;
  if (id === applied) return;
  if (id.startsWith(BACKGROUND_PREFIX) && !backgrounds.has(id)) {
    try {
      rememberBackgrounds(await api.iconBackgrounds());
    } catch {
      // The default icon, below.
    }
  }
  const icon = resolveAppIcon(id);
  try {
    const data = icon.id === 'default' ? null : await png(icon);
    // A slower image decode must not replace a more recently picked icon.
    if (request !== requested) return;
    await api.setAppIcon(data);
    applied = id;
  } catch (e) {
    console.warn('app icon', e);
  }
}
