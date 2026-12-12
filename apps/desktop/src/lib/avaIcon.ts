import type { AvaLook } from '@ava/ui/types.ts';

import manifest from '@/assets/ava-icon-3d/manifest.json';

import {
  type AppIconChoice,
  type AvaRecipe,
  BACKGROUND_PREFIX,
  GALLERY_ICONS,
  canvasPng,
  drawGround,
  groundImage,
  loadGeneratedGrounds,
  showInDock,
} from './appIcon';

/**
 * AVA the character as an app icon, in 3D: the kit in `assets/ava-icon-3d` (aligned WebP layers on one 1024 canvas,
 * synced from the kit with `scripts/sync-ava-3d.mjs`): backgrounds, bodies, eyes and accessories, with preset recipes
 * in its `manifest.json`. The default is the kit's original AVA on the lilac grid, the app bundle's own icon.
 */

/** The default app icon: the original AVA, the app bundle's own icon. */
export const DEFAULT_ICON = 'default';

export type AvaLayer = 'background' | 'body' | 'eyes' | 'accessory';

/**
 * A part of the kit. An accessory has a `slot` (one worn per slot), an `order` (lower is drawn first, under the
 * others) and a `category` it is listed under; a colour variant names its `family`, the accessory it is a colour of.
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
  parts: AvaPart[];
  byId: ReadonlyMap<string, AvaPart>;
  presets: AvaPreset[];
  /** The original AVA: what Reset and a picture ground start from. */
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

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Each part's picture, as a URL: the pictures load only when shown. */
const FILES = import.meta.glob<string>('../assets/ava-icon-3d/*/*.webp', {
  query: '?url',
  import: 'default',
  eager: true,
});
const URLS = new Map<string, string>();

/** A 3D preset's id in settings.json: `3d:` then the kit's id (as 0.6.0-exp.1 saved it). */
const PREFIX = '3d:';

const ORIGINAL: AvaRecipe = {
  background: 'bg-lilac-grid',
  body: 'body-original',
  eyes: 'eyes-original',
  accessories: [],
};

function kitOf(): AvaKit {
  const parts: AvaPart[] = [];
  for (const entry of manifest.parts) {
    const layer = layerOf(entry.layer);
    if (!layer) continue;
    const slot = str(Reflect.get(entry, 'slot'));
    const category = str(Reflect.get(entry, 'category')) ?? slot;
    const order: unknown = Reflect.get(entry, 'order');
    const part: AvaPart = { id: entry.id, label: entry.label, layer, order: typeof order === 'number' ? order : 0 };
    if (layer === 'accessory') Object.assign(part, { slot: slot ?? category, category });
    const swatch = str(Reflect.get(entry, 'swatch'));
    if (swatch) part.swatch = swatch;
    // Colour variants: every member lists its family, the first id is the one the others are colours of.
    const variants: unknown = Reflect.get(entry, 'variants');
    if (Array.isArray(variants) && typeof variants[0] === 'string' && variants[0] !== entry.id) {
      part.family = variants[0];
    }
    parts.push(part);
    const url = FILES[`../assets/ava-icon-3d/${entry.file}`];
    if (url) URLS.set(part.id, url);
  }
  const byId = new Map(parts.map((part) => [part.id, part]));
  const kit: AvaKit = {
    parts,
    byId,
    presets: [],
    original: ORIGINAL,
    categories: [...new Set(parts.flatMap((p) => (p.layer === 'accessory' && p.category ? [p.category] : [])))],
  };
  kit.presets = manifest.presets.map((preset) => {
    const of = (layer: AvaLayer) => preset.parts.find((id) => byId.get(id)?.layer === layer);
    const recipe: AvaRecipe = {
      background: of('background') ?? ORIGINAL.background,
      body: of('body') ?? ORIGINAL.body,
      eyes: of('eyes') ?? ORIGINAL.eyes,
      accessories: accessoriesOf(kit, preset.parts),
    };
    const id = choiceKey(recipe) === choiceKey(ORIGINAL) ? DEFAULT_ICON : `${PREFIX}${preset.id}`;
    return { id, label: preset.label, recipe };
  });
  return kit;
}

export const KIT = kitOf();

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

/** A gallery picture or a generated ground, as the original AVA on it. */
function isPictureGround(id: string): boolean {
  return id.startsWith(BACKGROUND_PREFIX) || GALLERY_ICONS.some((i) => i.id === id);
}

/** Whether a recipe's background is one of the kit's own (not a picture ground). */
export function isKitBackground(recipe: AvaRecipe): boolean {
  return KIT.byId.get(recipe.background)?.layer === 'background';
}

/** A part of `layer` when the kit has it, else the original's. */
function partOr(id: unknown, layer: 'background' | 'body' | 'eyes'): string {
  return typeof id === 'string' && KIT.byId.get(id)?.layer === layer ? id : ORIGINAL[layer];
}

/**
 * A recipe as settings.json holds it. A flat one, from before the flat kit went (no `style`), keeps the parts the 3D
 * kit has under the same ids, the original's for the others.
 */
function recipeFrom(value: unknown): AvaRecipe | null {
  if (typeof value !== 'object' || value === null) return null;
  const background: unknown = Reflect.get(value, 'background');
  const accessories: unknown = Reflect.get(value, 'accessories');
  if (typeof background !== 'string') return null;
  return {
    background: isPictureGround(background) ? background : partOr(background, 'background'),
    body: partOr(Reflect.get(value, 'body'), 'body'),
    eyes: partOr(Reflect.get(value, 'eyes'), 'eyes'),
    accessories: Array.isArray(accessories) ? accessoriesOf(KIT, accessories) : [],
  };
}

/**
 * `appIcon` from settings.json: a preset, a gallery picture, a generated ground or a recipe; the default else. The
 * icons of before (`default`, the classic grounds, the flat kit's presets) give the default.
 */
export function appIconOf(value: unknown): AppIconChoice {
  if (typeof value === 'string') {
    if (isPictureGround(value) || KIT.presets.some((p) => p.id === value)) return value;
    return DEFAULT_ICON;
  }
  const recipe = recipeFrom(value);
  return recipe ? choiceOf(recipe) : DEFAULT_ICON;
}

/** The AVA a choice draws: a preset's recipe, the original AVA on a picture ground, or the recipe itself. */
export function avaRecipeOf(choice: AppIconChoice): AvaRecipe {
  if (typeof choice !== 'string') return choice;
  if (isPictureGround(choice)) return { ...ORIGINAL, background: choice };
  return KIT.presets.find((p) => p.id === choice)?.recipe ?? ORIGINAL;
}

/** A name for a choice, to compare two of them. */
export function choiceKey(choice: AppIconChoice): string {
  if (typeof choice === 'string') return choice;
  return ['ava3d', choice.background, choice.body, choice.eyes, ...choice.accessories].join(':');
}

/** What to save for a recipe: the preset it matches, the picture ground the original AVA stands on, or the recipe. */
export function choiceOf(recipe: AvaRecipe): AppIconChoice {
  const key = choiceKey(recipe);
  const preset = KIT.presets.find((p) => choiceKey(p.recipe) === key);
  if (preset) return preset.id;
  if (isPictureGround(recipe.background) && key === choiceKey({ ...ORIGINAL, background: recipe.background })) {
    return recipe.background;
  }
  return recipe;
}

/** The choice for a picture ground: the original AVA on it. */
export function pictureChoice(ground: string): AppIconChoice {
  return choiceOf({ ...ORIGINAL, background: ground });
}

/** The recipe with `id` worn, in place of what was in its slot; worn already, it comes off. */
export function toggleAccessory(recipe: AvaRecipe, id: string): AvaRecipe {
  const slot = KIT.byId.get(id)?.slot;
  const worn = recipe.accessories.includes(id);
  const others = recipe.accessories.filter((a) => KIT.byId.get(a)?.slot !== slot);
  return { ...recipe, accessories: accessoriesOf(KIT, worn ? others : [...others, id]) };
}

/** An accessory and its colour variants: the parts the builder shows as one choice with swatches. */
export function familyMembers(kit: AvaKit, part: AvaPart): AvaPart[] {
  const base = part.family ?? part.id;
  return kit.parts.filter((p) => p.id === base || p.family === base);
}

function pick<T>(list: readonly T[]): T | undefined {
  return list[Math.floor(Math.random() * list.length)];
}

/** A background, body and eyes at random, and an accessory or two now and then. */
export function randomAva(kit: AvaKit): AvaRecipe {
  const { original } = kit;
  const slots = [...new Set(kitParts(kit, 'accessory').flatMap((p) => (p.slot ? [p.slot] : [])))];
  const accessories: string[] = [];
  for (const slot of slots.sort(() => Math.random() - 0.5)) {
    if (accessories.length < 2 && Math.random() < 0.3) {
      const worn = pick(kitParts(kit, 'accessory').filter((p) => p.slot === slot));
      if (worn) accessories.push(worn.id);
    }
  }
  return {
    background: pick(kitParts(kit, 'background'))?.id ?? original.background,
    body: pick(kitParts(kit, 'body'))?.id ?? original.body,
    eyes: pick(kitParts(kit, 'eyes'))?.id ?? original.eyes,
    accessories: accessoriesOf(kit, accessories),
  };
}

/** A part's picture, if the kit has it. */
export function partUrl(id: string): string | undefined {
  return URLS.get(id);
}

/** The kit's corner shape: a ground's picture, whose alpha cuts a picture ground the way the kit's are. */
export const MASK = URLS.get('bg-white') ?? URLS.get(ORIGINAL.background);

/**
 * An icon's layers, bottom to top, as picture URLs: the kit's ground (none on a picture ground, `withGround` false
 * for AVA alone), the body, the eyes, the accessories.
 */
export function avaLayers(recipe: AvaRecipe, withGround = true): string[] {
  const ground = isKitBackground(recipe) ? recipe.background : null;
  const ids = [withGround ? ground : null, recipe.body, recipe.eyes, ...accessoriesOf(KIT, recipe.accessories)];
  return ids.flatMap((id) => {
    const url = id ? URLS.get(id) : undefined;
    return url ? [url] : [];
  });
}

/**
 * The picture Discord shows for a choice: its preset's, committed in `brand/presence/` (a link Discord can load); a
 * picture ground or a recipe of one's own (made on this Mac only) shows the original AVA.
 */
export function presenceImage(choice: AppIconChoice): string {
  const preset = typeof choice === 'string' && choice.startsWith(PREFIX) ? choice.slice(PREFIX.length) : 'ava';
  return `https://raw.githubusercontent.com/TheoBIET/AVA-Code/experimental/apps/desktop/brand/presence/${preset}.png`;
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

/** An icon at 1024 px as base64 PNG: a picture ground cut by the kit's shape, then each layer on the macOS grid. */
async function avaPng(recipe: AvaRecipe): Promise<string> {
  const picture = await pictureOf(recipe);
  return canvasPng(async (context) => {
    if (picture && MASK) {
      const cut = document.createElement('canvas');
      cut.width = cut.height = 1024;
      const ground = cut.getContext('2d');
      if (ground) {
        const square = new Path2D();
        square.rect(100, 100, 824, 824);
        await drawGround(ground, picture, square);
        // Kept only where the kit's ground is: its rounded corners.
        ground.globalCompositeOperation = 'destination-in';
        ground.drawImage(await imageOf(MASK), 100, 100, 824, 824);
        context.drawImage(cut, 0, 0);
      }
    }
    for (const url of avaLayers(recipe)) context.drawImage(await imageOf(url), 100, 100, 824, 824);
  });
}

/** Shows the chosen icon in the Dock: an AVA drawn from its parts; the default is the app bundle's own icon. */
export function applyIcon(choice: AppIconChoice) {
  if (choice === DEFAULT_ICON) return showInDock(DEFAULT_ICON, () => Promise.resolve(null));
  const recipe = avaRecipeOf(choice);
  return showInDock(choiceKey(choice), () => avaPng(recipe));
}

/** The faces AVA pulls, each as the eyes that draw it in the kit, first found wins. */
export type AvaExpression =
  | 'happy'
  | 'sleepy'
  | 'sleepyHalf'
  | 'surprised'
  | 'heart'
  | 'star'
  | 'starry'
  | 'focused'
  | 'determined'
  | 'wink'
  | 'crying'
  | 'dizzy'
  | 'lookLeft'
  | 'lookUp';
const EXPRESSION_EYES: Record<AvaExpression, string[]> = {
  happy: ['eyes-happy'],
  sleepy: ['eyes-sleepy'],
  sleepyHalf: ['eyes-sleepy-half'],
  surprised: ['eyes-surprised'],
  heart: ['eyes-heart'],
  star: ['eyes-sparkle'],
  starry: ['eyes-starry', 'eyes-sparkle'],
  focused: ['eyes-focused'],
  determined: ['eyes-determined'],
  wink: ['eyes-wink'],
  crying: ['eyes-crying'],
  dizzy: ['eyes-dizzy'],
  lookLeft: ['eyes-looking-left'],
  lookUp: ['eyes-looking-up'],
};

/** The eyes of an expression in a kit; none when the kit has no such eyes (the face then stays as it is). */
export function expressionEyes(kit: AvaKit, expression: AvaExpression): string | undefined {
  return EXPRESSION_EYES[expression].find((id) => kit.byId.get(id)?.layer === 'eyes');
}

/** The same number from the same text, every time (FNV-1a). */
function hashOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

/** A small seeded generator (mulberry32): numbers in [0, 1) that follow from `seed` alone. */
function seededRandom(seed: string): () => number {
  let state = hashOf(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The eyes a seeded AVA may have: friendly ones, the original most often. */
const SEEDED_EYES = ['eyes-original', 'eyes-original', 'eyes-original', 'eyes-happy', 'eyes-wink', 'eyes-determined'];

/**
 * An AVA that follows from `seed` alone (a bot's id, a session's path): every agent looks different and keeps its
 * look. Nothing in the hand: a held prop is what an AVA does (coding, reading), not who it is.
 */
export function seededAva(seed: string): AvaLook {
  const next = seededRandom(seed);
  const choose = <T>(list: readonly T[]): T | undefined => list[Math.floor(next() * list.length)];
  const bodies = kitParts(KIT, 'body');
  const wearable = kitParts(KIT, 'accessory').filter((p) => p.slot && p.slot !== 'hand' && !p.family);
  const slots = [...new Set(wearable.map((p) => p.slot))];
  const accessories: string[] = [];
  const roll = next();
  let count = 2;
  if (roll < 0.35) count = 0;
  else if (roll < 0.7) count = 1;
  for (let i = 0; i < count; i++) {
    const slot = choose(slots.filter((s) => !accessories.some((id) => KIT.byId.get(id)?.slot === s)));
    const worn = choose(wearable.filter((p) => p.slot === slot));
    if (worn) accessories.push(worn.id);
  }
  const eyes = choose(SEEDED_EYES.filter((id) => KIT.byId.get(id)?.layer === 'eyes')) ?? KIT.original.eyes;
  return { body: choose(bodies)?.id ?? KIT.original.body, eyes, accessories: accessoriesOf(KIT, accessories) };
}

/** What a character is drawn from: a recipe's body, eyes and accessories, its ground left out. */
export function lookOf(recipe: AvaLook | AvaRecipe): AvaLook {
  return { body: recipe.body, eyes: recipe.eyes, accessories: [...recipe.accessories] };
}

/** An AVA's parts checked against the kit: parts it lacks become the original's, so an old or foreign look still draws. */
export function knownLook(look: AvaLook | null | undefined): AvaLook | null {
  if (!look) return null;
  return {
    body: partOr(look.body, 'body'),
    eyes: partOr(look.eyes, 'eyes'),
    accessories: accessoriesOf(KIT, look.accessories),
  };
}
