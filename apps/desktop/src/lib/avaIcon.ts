import { useEffect, useSyncExternalStore } from 'react';

import manifest3d from '@/assets/ava-icon-3d/manifest.json';
import manifest from '@/assets/ava-icon/manifest.json';

import {
  type AppIconChoice,
  type AvaRecipe,
  BACKGROUND_PREFIX,
  GALLERY_ICONS,
  canvasPng,
  drawGround,
  drawSvg,
  groundImage,
  loadGeneratedGrounds,
  showInDock,
} from './appIcon';

/**
 * AVA the character as an app icon, in two styles: Flat, the designer's kit in `assets/ava-icon` (SVG parts stacked
 * into one SVG here), and 3D, the kit in `assets/ava-icon-3d` (aligned WebP layers, synced from the 3D kit with
 * `scripts/sync-ava-3d.mjs`). Both put backgrounds, bodies, eyes and accessories on one 1024 canvas, with preset recipes
 * in their `manifest.json`. Every app icon is AVA: the default is the designer's own drawing, the app bundle's icon.
 */

/** The default app icon: the designer's AVA (`brand/ava-icone-perle-entier.svg`), the app bundle's own icon. */
export const DEFAULT_ICON = 'default';
/** That drawing, served from `public/`: it fills its 1024 canvas, without the macOS margin. */
export const DEFAULT_ICON_URL = '/icon.svg';

export type AvaStyle = 'flat' | '3d';
export type AvaLayer = 'background' | 'body' | 'eyes' | 'accessory';

/**
 * A part of a kit. An accessory has a `slot` (one worn per slot), an `order` (lower is drawn first, under the others)
 * and a `category` it is listed under; a colour variant names its `family`, the accessory it is a colour of, and may
 * carry a `swatch` colour.
 */
export type AvaPart = {
  id: string;
  label: string;
  layer: AvaLayer;
  slot?: string;
  order: number;
  category?: string;
  family?: string;
  swatch?: string;
};
export type AvaPreset = { id: string; label: string; recipe: AvaRecipe };

export type AvaKit = {
  style: AvaStyle;
  parts: AvaPart[];
  byId: ReadonlyMap<string, AvaPart>;
  presets: AvaPreset[];
  /** The original AVA of the kit: what Reset and a picture ground start from. */
  original: AvaRecipe;
  /** The accessories' categories, in the order the builder lists them. */
  categories: string[];
};

const LAYERS: AvaLayer[] = ['background', 'body', 'eyes', 'accessory'];
const layerOf = (value: unknown) => LAYERS.find((l) => l === value);

const CATEGORY_NAMES: Record<string, string> = {
  ears: 'Ears',
  head: 'Head',
  face: 'Face',
  torso: 'Torso',
  neck: 'Neck',
  hand: 'In hand',
  held: 'In hand',
  around: 'Around',
};

/** A category's name in the builder. */
export function categoryName(category: string): string {
  return CATEGORY_NAMES[category] ?? category.charAt(0).toUpperCase() + category.slice(1);
}

/** A part of a kit as its manifest gives it: checked field by field, a newer kit may add some. */
type RawPart = { id: string; label: string; file: string; layer: string; slot?: string; order?: number };

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function kitOf(
  style: AvaStyle,
  raw: { parts: readonly RawPart[]; presets: readonly { id: string; label: string; parts: readonly string[] }[] },
  original: Omit<AvaRecipe, 'style'>,
  orderOf: (part: RawPart) => number,
  file?: (part: AvaPart, path: string) => void,
): AvaKit {
  const parts: AvaPart[] = [];
  const seen = new Set<string>();
  const add = (part: AvaPart, path: unknown) => {
    if (seen.has(part.id)) return;
    seen.add(part.id);
    parts.push(part);
    if (typeof path === 'string') file?.(part, path);
  };
  for (const entry of raw.parts) {
    const layer = layerOf(entry.layer);
    if (!layer) continue;
    const category = str(Reflect.get(entry, 'category')) ?? entry.slot;
    const part: AvaPart = { id: entry.id, label: entry.label, layer, order: orderOf(entry) };
    if (layer === 'accessory') Object.assign(part, { slot: entry.slot ?? category, category });
    add(part, entry.file);
    // Colour variants: other parts named by id, or parts of their own listed here.
    const variants: unknown = Reflect.get(entry, 'variants');
    if (!Array.isArray(variants)) continue;
    for (const [i, variant] of variants.entries()) {
      if (typeof variant === 'string') {
        if (variant !== entry.id) familyOf.set(`${style}:${variant}`, entry.id);
        continue;
      }
      if (typeof variant !== 'object' || variant === null) continue;
      const id = str(Reflect.get(variant, 'id')) ?? `${entry.id}-${i + 1}`;
      add(
        {
          ...part,
          id,
          label: str(Reflect.get(variant, 'label')) ?? part.label,
          family: entry.id,
          swatch: str(Reflect.get(variant, 'color')) ?? str(Reflect.get(variant, 'swatch')),
        },
        Reflect.get(variant, 'file'),
      );
    }
  }
  for (const part of parts) {
    const family = familyOf.get(`${style}:${part.id}`);
    if (family && !part.family && seen.has(family)) part.family = family;
  }
  const byId = new Map(parts.map((part) => [part.id, part]));
  const kit: AvaKit = {
    style,
    parts,
    byId,
    presets: [],
    original: style === '3d' ? { style: '3d', ...original } : original,
    categories: [...new Set(parts.flatMap((p) => (p.layer === 'accessory' && p.category ? [p.category] : [])))],
  };
  kit.presets = raw.presets.map((preset) => {
    const of = (layer: AvaLayer) => preset.parts.find((id) => byId.get(id)?.layer === layer);
    const recipe: AvaRecipe = {
      ...kit.original,
      background: of('background') ?? original.background,
      body: of('body') ?? original.body,
      eyes: of('eyes') ?? original.eyes,
      accessories: accessoriesOf(kit, preset.parts),
    };
    return { id: presetId(kit, preset.id, recipe), label: preset.label, recipe };
  });
  return kit;
}

/** A 3D preset's id in settings.json: the style, then the kit's id. */
const PREFIX_3D = '3d:';

/** Colour variants named by id, as `<style>:<id>` → the accessory they are a colour of. */
const familyOf = new Map<string, string>();

/** Clothing below neckwear, hats and glasses over the head, what AVA holds in front: the flat kit's stacking rule. */
const FLAT_ORDER = ['torso', 'neck', 'head', 'face', 'hand'];

/** Each 3D part's picture, as a URL: the pictures load only when shown. */
const FILES_3D = import.meta.glob<string>('../assets/ava-icon-3d/*/*.webp', {
  query: '?url',
  import: 'default',
  eager: true,
});
const URLS_3D = new Map<string, string>();

export const FLAT_KIT = kitOf(
  'flat',
  manifest,
  { background: 'bg-lilac-grid', body: 'body-original', eyes: 'eyes-original', accessories: [] },
  (part) => (part.slot ? FLAT_ORDER.indexOf(part.slot) : FLAT_ORDER.length),
);

export const KIT_3D = kitOf(
  '3d',
  manifest3d,
  { background: 'bg-lilac-grid', body: 'body-original', eyes: 'eyes-original', accessories: [] },
  (part) => part.order ?? 0,
  (part, path) => {
    const url = FILES_3D[`../assets/ava-icon-3d/${path}`];
    if (url) URLS_3D.set(part.id, url);
  },
);

export const KITS: Record<AvaStyle, AvaKit> = { flat: FLAT_KIT, '3d': KIT_3D };

/** The designer's AVA in the flat kit: the lilac grid, the pearl gradient, the starry eyes. */
export const ORIGINAL_AVA = FLAT_KIT.original;
/** The flat kit's presets, the default first (the original AVA stands for the designer's drawing). */
export const AVA_PRESETS = FLAT_KIT.presets;

/** How a preset is saved: the flat original as the default, a 3D one with the style before its id. */
function presetId(kit: AvaKit, id: string, recipe: AvaRecipe): string {
  if (kit.style === '3d') return `${PREFIX_3D}${id}`;
  return choiceKey(recipe) === choiceKey(kit.original) ? DEFAULT_ICON : id;
}

export function styleOf(choice: AppIconChoice): AvaStyle {
  if (typeof choice === 'string') return choice.startsWith(PREFIX_3D) ? '3d' : 'flat';
  return choice.style === '3d' ? '3d' : 'flat';
}

export function kitOfRecipe(recipe: AvaRecipe): AvaKit {
  return recipe.style === '3d' ? KIT_3D : FLAT_KIT;
}

export function kitParts(kit: AvaKit, layer: AvaLayer): AvaPart[] {
  return kit.parts.filter((part) => part.layer === layer);
}

/** Known accessories only, one per slot (the first wins), in drawing order. */
function accessoriesOf(kit: AvaKit, ids: readonly unknown[]): string[] {
  const taken = new Set<string>();
  const kept: AvaPart[] = [];
  for (const id of ids) {
    const part = typeof id === 'string' ? kit.byId.get(id) : undefined;
    if (!part?.slot || part.layer !== 'accessory' || taken.has(part.slot)) continue;
    taken.add(part.slot);
    kept.push(part);
  }
  return kept.sort((a, b) => a.order - b.order).map((part) => part.id);
}

function isPart(kit: AvaKit, id: unknown, layer: AvaLayer): id is string {
  return typeof id === 'string' && kit.byId.get(id)?.layer === layer;
}

/** A gallery picture or a generated ground, as the original AVA on it. */
function isPictureGround(id: string): boolean {
  return id.startsWith(BACKGROUND_PREFIX) || GALLERY_ICONS.some((i) => i.id === id);
}

/** Whether a recipe's background is one of its kit's own (not a picture ground). */
export function isKitBackground(recipe: AvaRecipe): boolean {
  return kitOfRecipe(recipe).byId.get(recipe.background)?.layer === 'background';
}

/** A recipe as settings.json holds it, each part checked against its style's kit; null when it is not one. */
function recipeFrom(value: unknown): AvaRecipe | null {
  if (typeof value !== 'object' || value === null) return null;
  const kit = Reflect.get(value, 'style') === '3d' ? KIT_3D : FLAT_KIT;
  const background: unknown = Reflect.get(value, 'background');
  const body: unknown = Reflect.get(value, 'body');
  const eyes: unknown = Reflect.get(value, 'eyes');
  const accessories: unknown = Reflect.get(value, 'accessories');
  if (typeof background !== 'string') return null;
  if (!isPart(kit, background, 'background') && !isPictureGround(background)) return null;
  if (!isPart(kit, body, 'body') || !isPart(kit, eyes, 'eyes')) return null;
  return {
    ...(kit.style === '3d' ? { style: '3d' as const } : {}),
    background,
    body,
    eyes,
    accessories: Array.isArray(accessories) ? accessoriesOf(kit, accessories) : [],
  };
}

/**
 * `appIcon` from settings.json: an AVA preset of either style, a gallery picture, a generated ground or a recipe; the
 * default else. The icons of before AVA (`default`, the classic grounds) and the original preset give the default;
 * a recipe without a style is Flat.
 */
export function appIconOf(value: unknown): AppIconChoice {
  if (typeof value === 'string') {
    if (isPictureGround(value) || [...AVA_PRESETS, ...KIT_3D.presets].some((p) => p.id === value)) return value;
    return DEFAULT_ICON;
  }
  const recipe = recipeFrom(value);
  return recipe ? choiceOf(recipe) : DEFAULT_ICON;
}

/** The AVA a choice draws: a preset's recipe, the original flat AVA on a picture ground, or the recipe itself. */
export function avaRecipeOf(choice: AppIconChoice): AvaRecipe {
  if (typeof choice !== 'string') return choice;
  if (isPictureGround(choice)) return { ...ORIGINAL_AVA, background: choice };
  const kit = KITS[styleOf(choice)];
  return kit.presets.find((p) => p.id === choice)?.recipe ?? kit.original;
}

/** A name for a choice, to compare two of them. */
export function choiceKey(choice: AppIconChoice): string {
  if (typeof choice === 'string') return choice;
  const head = choice.style === '3d' ? 'ava3d' : 'ava';
  return [head, choice.background, choice.body, choice.eyes, ...choice.accessories].join(':');
}

/** What to save for a recipe: the preset it matches, the picture ground the flat AVA stands on, or the recipe. */
export function choiceOf(recipe: AvaRecipe): AppIconChoice {
  const key = choiceKey(recipe);
  const preset = kitOfRecipe(recipe).presets.find((p) => choiceKey(p.recipe) === key);
  if (preset) return preset.id;
  if (isPictureGround(recipe.background) && key === choiceKey({ ...ORIGINAL_AVA, background: recipe.background })) {
    return recipe.background;
  }
  return recipe;
}

/** The choice for a picture ground in a style: the original AVA of that style on it. */
export function pictureChoice(style: AvaStyle, ground: string): AppIconChoice {
  return choiceOf({ ...KITS[style].original, background: ground });
}

/** The recipe with `id` worn, in place of what was in its slot; worn already, it comes off. */
export function toggleAccessory(recipe: AvaRecipe, id: string): AvaRecipe {
  const kit = kitOfRecipe(recipe);
  const slot = kit.byId.get(id)?.slot;
  const worn = recipe.accessories.includes(id);
  const others = recipe.accessories.filter((a) => kit.byId.get(a)?.slot !== slot);
  return { ...recipe, accessories: accessoriesOf(kit, worn ? others : [...others, id]) };
}

/** An accessory and its colour variants: the parts the builder shows as one choice with swatches. */
export function familyMembers(kit: AvaKit, part: AvaPart): AvaPart[] {
  const base = part.family ?? part.id;
  return kit.parts.filter((p) => p.id === base || p.family === base);
}

function pick<T>(list: readonly T[]): T | undefined {
  return list[Math.floor(Math.random() * list.length)];
}

/** A kit background, body and eyes at random, and an accessory or two now and then. */
export function randomAva(kit: AvaKit): AvaRecipe {
  const { original } = kit;
  const body = pick(kitParts(kit, 'body'))?.id ?? original.body;
  const slots = [...new Set(kitParts(kit, 'accessory').flatMap((p) => (p.slot ? [p.slot] : [])))];
  const accessories: string[] = [];
  for (const slot of slots.sort(() => Math.random() - 0.5)) {
    if (accessories.length < 2 && Math.random() < 0.3) {
      const worn = pick(kitParts(kit, 'accessory').filter((p) => p.slot === slot));
      if (worn) accessories.push(worn.id);
    }
  }
  return {
    ...original,
    background: pick(kitParts(kit, 'background'))?.id ?? original.background,
    body,
    // The flat kit's advice: on the black body, the moonlight eyes read best.
    eyes:
      body === 'body-black' && kit.byId.has('eyes-moonlight')
        ? 'eyes-moonlight'
        : (pick(kitParts(kit, 'eyes'))?.id ?? original.eyes),
    accessories: accessoriesOf(kit, accessories),
  };
}

// The flat parts' SVG text: a chunk of its own, loaded the first time a flat AVA icon is drawn.
type PartSvgs = ReadonlyMap<string, string>;
let parts: PartSvgs | null = null;
let loading: Promise<PartSvgs> | null = null;
const listeners = new Set<() => void>();

export function loadAvaParts(): Promise<PartSvgs> {
  loading ??= import('./avaIconParts').then((module) => {
    parts = module.PART_SVGS;
    for (const listener of listeners) listener();
    return module.PART_SVGS;
  });
  return loading;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The flat parts once loaded, null before; loaded at first use when `needed`. */
export function useAvaParts(needed = true): PartSvgs | null {
  const loaded = useSyncExternalStore(subscribe, () => parts);
  useEffect(() => {
    if (!loaded && needed) void loadAvaParts();
  }, [loaded, needed]);
  return loaded;
}

/** The flat kit's macOS corner shape, on its 1024 canvas: every background is cut to it. */
function outlineOf(svgs: PartSvgs): string {
  return /<path d="([^"]+)"/.exec(svgs.get('bg-white') ?? '')?.[1] ?? 'M0 0H1024V1024H0Z';
}

/** A kit fills its whole canvas; an app icon sits on the macOS grid, an 824 square with a 100 margin. */
const SCALE = 824 / 1024;

/**
 * A flat icon as one SVG: the background (unless a picture is drawn under it, `imageGround`), the body, the eyes, the
 * accessories. A picture ground that is not known gives the original lilac grid.
 */
export function avaSvg(recipe: AvaRecipe, svgs: PartSvgs, imageGround: boolean): string {
  let ground: string | null = recipe.background;
  if (!isKitBackground(recipe)) ground = imageGround ? null : ORIGINAL_AVA.background;
  const layers = [ground, recipe.body, recipe.eyes, ...accessoriesOf(FLAT_KIT, recipe.accessories)]
    .map((id) => (id ? `<g>${svgs.get(id) ?? ''}</g>` : ''))
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<g transform="translate(100 100) scale(${SCALE})">
${layers}
</g>
</svg>`;
}

/** A flat AVA alone, without the ground: the small mark of a chosen icon (the Home button). */
export function avaMarkSvg(recipe: AvaRecipe, svgs: PartSvgs): string {
  const layers = [recipe.body, recipe.eyes, ...accessoriesOf(FLAT_KIT, recipe.accessories)]
    .map((id) => `<g>${svgs.get(id) ?? ''}</g>`)
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">\n${layers}\n</svg>`;
}

const urls = new Map<string, string>();

/** `avaSvg` as a data URL, kept for the next time the same icon shows. */
export function avaUrl(recipe: AvaRecipe, svgs: PartSvgs, imageGround: boolean): string {
  const key = `${choiceKey(recipe)}${imageGround ? ':image' : ''}`;
  let url = urls.get(key);
  if (!url) {
    // The builder makes many: start over past a few hundred.
    if (urls.size > 400) urls.clear();
    url = `data:image/svg+xml,${encodeURIComponent(avaSvg(recipe, svgs, imageGround))}`;
    urls.set(key, url);
  }
  return url;
}

/** The flat kit's corner shape as a CSS mask, to cut a picture ground the way the kit's backgrounds are. */
export function outlineMask(svgs: PartSvgs): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><path d="${outlineOf(svgs)}"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** A 3D part's picture, if the kit has it. */
export function part3dUrl(id: string): string | undefined {
  return URLS_3D.get(id);
}

/** The 3D kit's corner shape: a ground's picture, whose alpha cuts a picture ground the way the kit's are. */
export const MASK_3D = URLS_3D.get('bg-white') ?? URLS_3D.get(KIT_3D.original.background);

/**
 * A 3D icon's layers, bottom to top, as picture URLs: the kit's ground (none on a picture ground, `withGround` false
 * for AVA alone), the body, the eyes, the accessories.
 */
export function ava3dLayers(recipe: AvaRecipe, withGround = true): string[] {
  const ground = isKitBackground(recipe) ? recipe.background : null;
  const ids = [withGround ? ground : null, recipe.body, recipe.eyes, ...accessoriesOf(KIT_3D, recipe.accessories)];
  return ids.flatMap((id) => {
    const url = id ? URLS_3D.get(id) : undefined;
    return url ? [url] : [];
  });
}

/** The picture ground a recipe stands on (a gallery picture, a generated one), loaded if not yet known. */
async function pictureOf(recipe: AvaRecipe): Promise<string | undefined> {
  const { background } = recipe;
  if (isKitBackground(recipe)) return undefined;
  if (!groundImage(background) && background.startsWith(BACKGROUND_PREFIX)) await loadGeneratedGrounds();
  return groundImage(background);
}

async function imageOf(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/** A flat icon at 1024 px as base64 PNG: a picture ground first (inside the SVG it could taint the canvas), then AVA. */
async function avaPng(recipe: AvaRecipe): Promise<string> {
  const svgs = await loadAvaParts();
  const image = await pictureOf(recipe);
  return canvasPng(async (context) => {
    if (image) {
      const shape = new Path2D();
      shape.addPath(new Path2D(outlineOf(svgs)), new DOMMatrix([SCALE, 0, 0, SCALE, 100, 100]));
      await drawGround(context, image, shape);
    }
    await drawSvg(context, avaUrl(recipe, svgs, !!image));
  });
}

/** A 3D icon at 1024 px as base64 PNG: a picture ground cut by the kit's shape, then each layer on the macOS grid. */
async function ava3dPng(recipe: AvaRecipe): Promise<string> {
  const picture = await pictureOf(recipe);
  return canvasPng(async (context) => {
    if (picture && MASK_3D) {
      const cut = document.createElement('canvas');
      cut.width = cut.height = 1024;
      const ground = cut.getContext('2d');
      if (ground) {
        const square = new Path2D();
        square.rect(100, 100, 824, 824);
        await drawGround(ground, picture, square);
        // Kept only where the kit's ground is: its rounded corners.
        ground.globalCompositeOperation = 'destination-in';
        ground.drawImage(await imageOf(MASK_3D), 100, 100, 824, 824);
        context.drawImage(cut, 0, 0);
      }
    }
    for (const url of ava3dLayers(recipe)) context.drawImage(await imageOf(url), 100, 100, 824, 824);
  });
}

/** Shows the chosen icon in the Dock: an AVA drawn from its parts; the default is the app bundle's own icon. */
export function applyIcon(choice: AppIconChoice) {
  if (choice === DEFAULT_ICON) return showInDock(DEFAULT_ICON, () => Promise.resolve(null));
  const recipe = avaRecipeOf(choice);
  return showInDock(choiceKey(choice), () => (recipe.style === '3d' ? ava3dPng(recipe) : avaPng(recipe)));
}
