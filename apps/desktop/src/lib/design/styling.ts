import { extendTailwindMerge } from 'tailwind-merge';

// A change made by hand to an element's look, as Tailwind classes: the class that says a value (`p-4`, `text-[13px]`),
// and which of the element's classes it takes the place of at the size its frame shows.

/** What the page says of its own scale: its theme's sizes in pixels, its colours by name. */
export type Theme = {
  /** Pixels of one spacing step; null for a Tailwind before 4, which has a fixed scale. */
  spacing: number | null;
  text: Record<string, number>;
  radius: Record<string, number>;
  colors: Record<string, string>;
};

/** The classes to take from the element and to give it. */
export type ClassEdit = { remove: string[]; add: string[] };

const TEXT = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30, '4xl': 36, '5xl': 48, '6xl': 60 };
const WEIGHTS: Record<number, string> = {
  100: 'thin',
  200: 'extralight',
  300: 'light',
  400: 'normal',
  500: 'medium',
  600: 'semibold',
  700: 'bold',
  800: 'extrabold',
  900: 'black',
};
const OLD_SCALE = new Set([
  0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64,
  72, 80, 96,
]);

const round = (n: number) => Math.round(n * 100) / 100;

/** `p-4`, or `p-[17px]` when the scale has no such step; `-mt-4` below zero. */
export function spacingClass(prefix: string, px: number, theme: Theme): string {
  const steps = round(Math.abs(px) / (theme.spacing ?? 4));
  const known = theme.spacing === null ? OLD_SCALE.has(steps) : Number.isInteger(steps * 2);
  if (!known) return `${prefix}-[${round(px)}px]`;
  return px < 0 && steps > 0 ? `-${prefix}-${steps}` : `${prefix}-${steps}`;
}

const named = (values: Record<string, number>, px: number) =>
  Object.entries(values).find(([, v]) => Math.abs(v - px) < 0.01)?.[0];

export function textSizeClass(px: number, theme: Theme): string {
  const name = named(Object.keys(theme.text).length > 0 ? theme.text : TEXT, px);
  return name ? `text-${name}` : `text-[${round(px)}px]`;
}

export const weightClass = (weight: number): string =>
  WEIGHTS[weight] ? `font-${WEIGHTS[weight]}` : `font-[${weight}]`;

export function radiusClass(px: number, theme: Theme): string {
  if (px === 0) return 'rounded-none';
  if (px >= 999) return 'rounded-full';
  const name = named(theme.radius, px);
  return name ? `rounded-${name}` : `rounded-[${round(px)}px]`;
}

/** `bg-primary` for a colour of the theme, `bg-[#ff0066]` for another. */
export const colorClass = (prefix: 'bg' | 'text', color: string): string =>
  color.startsWith('#') ? `${prefix}-[${color.toLowerCase()}]` : `${prefix}-${color}`;

/** A class as `variants:utility`, its variants as written. */
export function splitClass(token: string): { variants: string; utility: string; important: boolean } {
  let depth = 0;
  let cut = -1;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ':' && depth === 0) cut = i;
  }
  const said = token.slice(cut + 1);
  const important = said.startsWith('!') || said.endsWith('!');
  return { variants: cut < 0 ? '' : token.slice(0, cut), utility: said.replace(/^!|!$/g, ''), important };
}

type Merge = (classes: string) => string;

/** tailwind-merge knowing the names of the theme (`text-body` is a size, `text-primary` a colour). */
function mergeFor(theme: Theme): Merge {
  return extendTailwindMerge({
    extend: {
      theme: {
        text: Object.keys(theme.text),
        radius: Object.keys(theme.radius),
        color: Object.keys(theme.colors),
      },
    },
  });
}

/** An element's classes, those that apply at its frame's size, and how its page says its sizes apart. */
export type Styled = { classes: string[]; active: string[]; mobileFirst?: boolean };

const SIZES = ['sm', 'md', 'lg', 'xl', '2xl'];
/** Below this, a frame shows the phone's version. */
const PHONE = 768;
const DESKTOP = 1024;

/** How narrow what a variant applies to is: the one that wins when several say the same thing. */
function rank(variants: string): number {
  if (!variants) return 0;
  const size = SIZES.indexOf(variants);
  return size >= 0 ? 1 + size : 10;
}

/**
 * The change that makes the element say `utility` at the size of its frame, and the size it applies from. A class that
 * says it there already gives its place. One that says it everywhere is kept for the other sizes when the frame is a
 * phone or a tablet: only what it shows changes. In a page written mobile first, what is said everywhere is the
 * phone's, so a desktop says its own from `md` up.
 */
export function classEdit(
  utility: string,
  element: Styled,
  width: number,
  theme: Theme,
): ClassEdit & { scope: string } {
  const merge = mergeFor(theme);
  // `a` then `b`: does `b` say all that `a` says?
  const replaces = (b: string, a: string) => a === b || merge(`${a} ${b}`) === b;
  const said = element.classes.map((token) => ({ token, ...splitClass(token) }));
  const about = said.filter((c) => replaces(utility, c.utility) || replaces(c.utility, utility));
  const here = about.filter((c) => element.active.includes(c.token));
  const winner = here.reduce<(typeof here)[number] | null>(
    (best, c) => (best === null || rank(c.variants) >= rank(best.variants) ? c : best),
    null,
  );
  let scope = winner?.variants ?? '';
  if (scope === '' && width >= DESKTOP && element.mobileFirst === true) scope = 'md';
  else if (scope === '' && width < DESKTOP) {
    // Larger sizes that say their own leave what is said everywhere to this one.
    const larger = about.some((c) => SIZES.indexOf(c.variants) >= (width < PHONE ? 0 : 2));
    if (width < PHONE) scope = winner && larger ? '' : 'max-md';
    else scope = 'md:max-lg';
  }
  const token = `${scope ? `${scope}:` : ''}${utility}${winner?.important ? '!' : ''}`;
  const remove = about.filter((c) => c.variants === scope && replaces(utility, c.utility)).map((c) => c.token);
  if (remove.length === 1 && remove[0] === token) return { remove: [], add: [], scope };
  return { remove, add: [token], scope };
}

/** Several changes as one: each made over what the ones before it left. */
export function classEdits(
  utilities: string[],
  element: Styled,
  width: number,
  theme: Theme,
): ClassEdit & { scope: string } {
  let { classes, active } = element;
  const remove = new Set<string>();
  const add = new Set<string>();
  let scope = '';
  for (const utility of utilities) {
    const edit = classEdit(utility, { classes, active, mobileFirst: element.mobileFirst }, width, theme);
    scope = edit.scope;
    for (const c of edit.remove) if (!add.delete(c)) remove.add(c);
    for (const c of edit.add) add.add(c);
    classes = [...classes.filter((c) => !edit.remove.includes(c)), ...edit.add];
    active = [...active, ...edit.add];
  }
  return { remove: [...remove], add: [...add], scope };
}

/** A scope in words: where a change shows. */
export function scopeName(scope: string): string {
  if (scope === '') return 'every size';
  if (scope === 'max-md') return 'phones only';
  if (scope === 'md:max-lg') return 'tablets only';
  if (scope === 'md') return 'tablets and desktops';
  if (SIZES.includes(scope)) return `${scope} and wider`;
  return `${scope} only`;
}

/** `rgb(255, 0, 102)` as `#ff0066`; null for a colour that is not opaque, or none. */
export function hexOf(color: string): string | null {
  const found = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(color.trim());
  if (!found) return null;
  const alpha = found[4];
  if (alpha !== undefined && parseFloat(alpha) !== (alpha.endsWith('%') ? 100 : 1)) return null;
  return `#${[found[1], found[2], found[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
}
