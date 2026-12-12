import { useEffect, useSyncExternalStore } from 'react';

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
 * AVA the character as an app icon: the designer's kit in `assets/ava-icon` (backgrounds, bodies, eyes and
 * accessories on one 1024 canvas, and preset recipes in `manifest.json`), stacked into one SVG here. Every app icon is
 * AVA: the default is the designer's own drawing of it, the one the app is bundled with.
 */

/** The default app icon: the designer's AVA (`brand/ava-icone-perle-entier.svg`), the app bundle's own icon. */
export const DEFAULT_ICON = 'default';
/** That drawing, served from `public/`: it fills its 1024 canvas, without the macOS margin. */
export const DEFAULT_ICON_URL = '/icon.svg';

export type AvaLayer = 'background' | 'body' | 'eyes' | 'accessory';

/** Where an accessory goes: one per slot. */
export const AVA_SLOTS = ['head', 'face', 'neck', 'torso', 'hand'] as const;
export type AvaSlot = (typeof AVA_SLOTS)[number];

export type AvaPart = { id: string; label: string; layer: AvaLayer; slot?: AvaSlot };
export type AvaPreset = { id: string; label: string; recipe: AvaRecipe };

const LAYERS: AvaLayer[] = ['background', 'body', 'eyes', 'accessory'];

export const AVA_PARTS: AvaPart[] = manifest.parts.flatMap((part) => {
  const layer = LAYERS.find((l) => l === part.layer);
  const slot = AVA_SLOTS.find((s) => s === part.slot);
  return layer ? [{ id: part.id, label: part.label, layer, ...(slot ? { slot } : {}) }] : [];
});

const PARTS = new Map(AVA_PARTS.map((part) => [part.id, part]));

export function avaParts(layer: AvaLayer): AvaPart[] {
  return AVA_PARTS.filter((part) => part.layer === layer);
}

/** The designer's AVA: the lilac grid, the pearl gradient, the starry eyes. */
export const ORIGINAL_AVA: AvaRecipe = {
  background: 'bg-lilac-grid',
  body: 'body-original',
  eyes: 'eyes-original',
  accessories: [],
};

/** Clothing below neckwear, hats and glasses over the head, what AVA holds in front: the kit's stacking rule. */
const DRAW_ORDER: AvaSlot[] = ['torso', 'neck', 'head', 'face', 'hand'];

function drawIndex(id: string): number {
  const slot = PARTS.get(id)?.slot;
  return slot ? DRAW_ORDER.indexOf(slot) : DRAW_ORDER.length;
}

/** Known accessories only, one per slot (the first wins), in drawing order. */
function accessoriesOf(ids: readonly unknown[]): string[] {
  const taken = new Set<AvaSlot>();
  const kept: string[] = [];
  for (const id of ids) {
    const slot = typeof id === 'string' ? PARTS.get(id)?.slot : undefined;
    if (typeof id !== 'string' || !slot || taken.has(slot)) continue;
    taken.add(slot);
    kept.push(id);
  }
  return kept.sort((a, b) => drawIndex(a) - drawIndex(b));
}

function isPart(id: unknown, layer: AvaLayer): id is string {
  return typeof id === 'string' && PARTS.get(id)?.layer === layer;
}

/** A kit background, a gallery picture, or a ground generated with Codex (`bg:<id>`). */
function isBackground(id: unknown): id is string {
  return (
    isPart(id, 'background') ||
    (typeof id === 'string' && (id.startsWith(BACKGROUND_PREFIX) || GALLERY_ICONS.some((i) => i.id === id)))
  );
}

export function isKitBackground(id: string): boolean {
  return PARTS.get(id)?.layer === 'background';
}

/** The kit's presets; the one that is the original AVA stands for the default, the designer's drawing of it. */
export const AVA_PRESETS: AvaPreset[] = manifest.presets.map((preset) => {
  const of = (layer: AvaLayer) => preset.parts.find((id) => isPart(id, layer));
  const recipe = {
    background: of('background') ?? ORIGINAL_AVA.background,
    body: of('body') ?? ORIGINAL_AVA.body,
    eyes: of('eyes') ?? ORIGINAL_AVA.eyes,
    accessories: accessoriesOf(preset.parts),
  };
  return { id: choiceKey(recipe) === choiceKey(ORIGINAL_AVA) ? DEFAULT_ICON : preset.id, label: preset.label, recipe };
});

/** A gallery picture or a generated ground, as the original AVA on it. */
function isPictureGround(id: string): boolean {
  return id.startsWith(BACKGROUND_PREFIX) || GALLERY_ICONS.some((i) => i.id === id);
}

/** A recipe as settings.json holds it, each part checked; null when it is not one. */
function recipeFrom(value: unknown): AvaRecipe | null {
  if (typeof value !== 'object' || value === null) return null;
  const background: unknown = Reflect.get(value, 'background');
  const body: unknown = Reflect.get(value, 'body');
  const eyes: unknown = Reflect.get(value, 'eyes');
  const accessories: unknown = Reflect.get(value, 'accessories');
  if (!isBackground(background) || !isPart(body, 'body') || !isPart(eyes, 'eyes')) return null;
  return { background, body, eyes, accessories: Array.isArray(accessories) ? accessoriesOf(accessories) : [] };
}

/**
 * `appIcon` from settings.json: an AVA preset, a gallery picture, a generated ground or a recipe; the default else.
 * The icons of before AVA (`default`, the classic grounds) and the original preset all give the default.
 */
export function appIconOf(value: unknown): AppIconChoice {
  if (typeof value === 'string') {
    if (isPictureGround(value) || AVA_PRESETS.some((p) => p.id === value)) return value;
    return DEFAULT_ICON;
  }
  const recipe = recipeFrom(value);
  return recipe ? choiceOf(recipe) : DEFAULT_ICON;
}

/** The AVA a choice draws: a preset's recipe, the original AVA on a picture ground, or the recipe itself. */
export function avaRecipeOf(choice: AppIconChoice): AvaRecipe {
  if (typeof choice !== 'string') return choice;
  if (isPictureGround(choice)) return { ...ORIGINAL_AVA, background: choice };
  return AVA_PRESETS.find((p) => p.id === choice)?.recipe ?? ORIGINAL_AVA;
}

/** A name for a choice, to compare two of them. */
export function choiceKey(choice: AppIconChoice): string {
  if (typeof choice === 'string') return choice;
  return ['ava', choice.background, choice.body, choice.eyes, ...choice.accessories].join(':');
}

/** What to save for a recipe: the preset it matches, the picture ground the original AVA stands on, or the recipe. */
export function choiceOf(recipe: AvaRecipe): AppIconChoice {
  const key = choiceKey(recipe);
  const preset = AVA_PRESETS.find((p) => choiceKey(p.recipe) === key);
  if (preset) return preset.id;
  if (isPictureGround(recipe.background) && key === choiceKey({ ...ORIGINAL_AVA, background: recipe.background })) {
    return recipe.background;
  }
  return recipe;
}

/** The recipe with `id` worn, in place of what was in its slot; worn already, it comes off. */
export function toggleAccessory(recipe: AvaRecipe, id: string): AvaRecipe {
  const slot = PARTS.get(id)?.slot;
  const worn = recipe.accessories.includes(id);
  const others = recipe.accessories.filter((a) => PARTS.get(a)?.slot !== slot);
  return { ...recipe, accessories: accessoriesOf(worn ? others : [...others, id]) };
}

function pick<T>(list: readonly T[]): T | undefined {
  return list[Math.floor(Math.random() * list.length)];
}

/** A kit background, body and eyes at random, and an accessory or two now and then. */
export function randomAva(): AvaRecipe {
  const body = pick(avaParts('body'))?.id ?? ORIGINAL_AVA.body;
  const accessories: string[] = [];
  for (const slot of [...AVA_SLOTS].sort(() => Math.random() - 0.5)) {
    if (accessories.length < 2 && Math.random() < 0.3) {
      const worn = pick(avaParts('accessory').filter((p) => p.slot === slot));
      if (worn) accessories.push(worn.id);
    }
  }
  return {
    background: pick(avaParts('background'))?.id ?? ORIGINAL_AVA.background,
    body,
    // The kit's advice: on the black body, the moonlight eyes read best.
    eyes: body === 'body-black' ? 'eyes-moonlight' : (pick(avaParts('eyes'))?.id ?? ORIGINAL_AVA.eyes),
    accessories: accessoriesOf(accessories),
  };
}

// The parts' SVG text: a chunk of its own, loaded the first time an AVA icon is drawn.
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

/** The parts once loaded, null before; loaded at first use when `needed`. */
export function useAvaParts(needed = true): PartSvgs | null {
  const loaded = useSyncExternalStore(subscribe, () => parts);
  useEffect(() => {
    if (!loaded && needed) void loadAvaParts();
  }, [loaded, needed]);
  return loaded;
}

/** The kit's macOS corner shape, on its 1024 canvas: every background is cut to it. */
function outlineOf(svgs: PartSvgs): string {
  return /<path d="([^"]+)"/.exec(svgs.get('bg-white') ?? '')?.[1] ?? 'M0 0H1024V1024H0Z';
}

/** The kit fills its whole canvas; an app icon sits on the macOS grid, an 824 square with a 100 margin. */
const SCALE = 824 / 1024;

/**
 * The icon as one SVG: the background (unless a picture is drawn under it, `imageGround`), the body, the eyes, the
 * accessories. A picture ground that is not known gives the original lilac grid.
 */
export function avaSvg(recipe: AvaRecipe, svgs: PartSvgs, imageGround: boolean): string {
  let ground: string | null = recipe.background;
  if (!isKitBackground(ground)) ground = imageGround ? null : ORIGINAL_AVA.background;
  const layers = [ground, recipe.body, recipe.eyes, ...accessoriesOf(recipe.accessories)]
    .map((id) => (id ? `<g>${svgs.get(id) ?? ''}</g>` : ''))
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<g transform="translate(100 100) scale(${SCALE})">
${layers}
</g>
</svg>`;
}

/** AVA alone, without the ground: the small mark of a chosen icon (the Home button). */
export function avaMarkSvg(recipe: AvaRecipe, svgs: PartSvgs): string {
  const layers = [recipe.body, recipe.eyes, ...accessoriesOf(recipe.accessories)]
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

/** The kit's corner shape as a CSS mask, to cut a picture ground the way the kit's backgrounds are. */
export function outlineMask(svgs: PartSvgs): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><path d="${outlineOf(svgs)}"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** The icon at 1024 px as base64 PNG: a picture ground first (inside the SVG it could taint the canvas), then AVA. */
async function avaPng(recipe: AvaRecipe): Promise<string> {
  const svgs = await loadAvaParts();
  const { background } = recipe;
  let image = isKitBackground(background) ? undefined : groundImage(background);
  if (!image && background.startsWith(BACKGROUND_PREFIX)) {
    await loadGeneratedGrounds();
    image = groundImage(background);
  }
  return canvasPng(async (context) => {
    if (image) {
      const shape = new Path2D();
      shape.addPath(new Path2D(outlineOf(svgs)), new DOMMatrix([SCALE, 0, 0, SCALE, 100, 100]));
      await drawGround(context, image, shape);
    }
    await drawSvg(context, avaUrl(recipe, svgs, !!image));
  });
}

/** Shows the chosen icon in the Dock: an AVA drawn from its parts; the default is the app bundle's own icon. */
export function applyIcon(choice: AppIconChoice) {
  if (choice === DEFAULT_ICON) return showInDock(DEFAULT_ICON, () => Promise.resolve(null));
  return showInDock(choiceKey(choice), () => avaPng(avaRecipeOf(choice)));
}
