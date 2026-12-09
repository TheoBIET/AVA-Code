import { api } from './api';

/**
 * The app icons to pick from in Settings › Appearance: AVA's mark (`public/logo.svg`) on other grounds. `ground` is a
 * top-to-bottom gradient; `mark` the caret's colour, `bar` the cursor's.
 */
export const APP_ICONS = [
  { id: 'default', name: 'AVA', ground: ['#1c1d22', '#16171b'], mark: '#f4f4f5', bar: '#5e6ad2' },
  { id: 'light', name: 'Paper', ground: ['#ffffff', '#ececef'], mark: '#16171b', bar: '#5e6ad2' },
  { id: 'indigo', name: 'Indigo', ground: ['#7681e4', '#4c56bd'], mark: '#ffffff', bar: '#ffffff' },
  { id: 'midnight', name: 'Midnight', ground: ['#22284a', '#0b0c16'], mark: '#c9cdff', bar: '#7f89ff' },
  { id: 'mint', name: 'Mint', ground: ['#19b48c', '#0b7a5f'], mark: '#ffffff', bar: '#c8f5e6' },
  { id: 'ember', name: 'Ember', ground: ['#e88a68', '#b6502e'], mark: '#ffffff', bar: '#ffe2d4' },
  { id: 'sunrise', name: 'Sunrise', ground: ['#f7c46c', '#e2655a'], mark: '#2a1712', bar: '#ffffff' },
  { id: 'graphite', name: 'Graphite', ground: ['#45464c', '#232428'], mark: '#e4e4e7', bar: '#a1a1aa' },
] as const;

export type AppIconId = (typeof APP_ICONS)[number]['id'];

type AppIcon = (typeof APP_ICONS)[number];

/** The icon as an SVG on the macOS icon grid: an 824 squircle with a 100 margin, as `public/logo.svg`. */
export function appIconSvg(icon: AppIcon): string {
  const [top, bottom] = icon.ground;
  // A light ground needs a dark edge to stand out on a light Dock or settings page.
  const edge = icon.id === 'light' ? '#000000' : '#ffffff';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>
<path d="M512 100C182.4 100 100 182.4 100 512s82.4 412 412 412 412-82.4 412-412S841.6 100 512 100Z" fill="url(#g)"/>
<path d="M512 100.5C182.8 100.5 100.5 182.8 100.5 512s82.3 411.5 411.5 411.5 411.5-82.3 411.5-411.5S841.2 100.5 512 100.5Z" fill="none" stroke="${edge}" stroke-opacity="${icon.id === 'light' ? 0.14 : 0.1}"/>
<path d="M322 704 L512 300 L702 704" fill="none" stroke="${icon.mark}" stroke-width="72" stroke-linecap="round" stroke-linejoin="round"/>
<rect x="436" y="560" width="152" height="60" rx="14" fill="${icon.bar}"/>
</svg>`;
}

export function appIconUrl(icon: AppIcon): string {
  return `data:image/svg+xml,${encodeURIComponent(appIconSvg(icon))}`;
}

/** The icon drawn at 1024 px, as base64 PNG: what the Dock takes. */
async function png(icon: AppIcon): Promise<string> {
  const image = new Image();
  image.src = appIconUrl(icon);
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  canvas.getContext('2d')?.drawImage(image, 0, 0, 1024, 1024);
  return canvas.toDataURL('image/png').split(',')[1] ?? '';
}

let applied: string = 'default';

/** Shows the icon in the Dock; the default is the app bundle's own icon. */
export async function applyAppIcon(id: string) {
  if (id === applied) return;
  applied = id;
  const icon = APP_ICONS.find((i) => i.id === id);
  try {
    await api.setAppIcon(!icon || icon.id === 'default' ? null : await png(icon));
  } catch (e) {
    console.warn('app icon', e);
  }
}
