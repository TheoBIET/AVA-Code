import type { IconName } from '@getnothing/icons/dynamic';
import type { LucideIcon } from 'lucide-react';

import { iconName } from './design/iconNames';
import { own } from './design/own';

/*
 * The icon sets an icon picked by name comes from (a design's icon node, a project's or a service's symbol), loaded
 * the first time one is needed, never in the main chunk: `@getnothing/icons`'s metadata (names, categories, tags),
 * and Lucide's icons, which drew these before and still draw a stored name getnothing lacks. A chunk that fails to
 * load gives an empty set (or null) and is asked for again next time.
 */

/** One getnothing icon, as its `metadata.json` describes it. */
export type IconMeta = { name: IconName; componentName: string; category: string; tags: string[] };

let meta: Promise<IconMeta[]> | null = null;
function metaOnce(): Promise<IconMeta[]> {
  // The package's own list of its icons: every name in it is one of its `IconName`s.
  meta ??= import('@getnothing/icons/metadata.json')
    .then((m) => m.default as IconMeta[])
    .catch((e: unknown) => {
      meta = null;
      throw e;
    });
  return meta;
}

/** getnothing's icons, in its order; none when its metadata would not load. */
export function loadIconMeta(): Promise<IconMeta[]> {
  return metaOnce().catch(() => []);
}

let names: Promise<ReadonlySet<string>> | null = null;
/** getnothing's icon names (`shopping-cart`); none when its metadata would not load. */
export function loadIconNames(): Promise<ReadonlySet<string>> {
  names ??= metaOnce()
    .then((all) => new Set<string>(all.map((i) => i.name)))
    .catch(() => {
      names = null;
      return new Set<string>();
    });
  return names;
}

let lucide: Promise<Record<string, LucideIcon> | null> | null = null;
/** Lucide's icons by component name (`ShoppingCart`), for names stored before getnothing; null when they would not load. */
export function loadLucideIcons(): Promise<Record<string, LucideIcon> | null> {
  lucide ??= import('lucide-react')
    .then((m): Record<string, LucideIcon> => m.icons)
    .catch(() => {
      lucide = null;
      return null;
    });
  return lucide;
}

/**
 * Lucide names getnothing also has, drawing something else: a symbol picked from Lucide under one of these names
 * takes the getnothing icon that means what it meant.
 */
const SAME_NAME_OTHER_MEANING: Readonly<Record<string, IconName>> = {
  // Lucide's are each other's: items in a row centred on a horizontal line, and the other way round.
  'align-center-horizontal': 'align-center-vertical',
  'align-center-vertical': 'align-center-horizontal',
  // Lucide's bars run horizontally.
  'chart-bar': 'chart-bar-horizontal',
  // Lucide's is a bulleted list; getnothing's three lines are a menu.
  list: 'list-bullets',
  // Lucide's is the food; getnothing's the hex nut on a bolt.
  nut: 'acorn',
  // Lucide's is a broadcast signal; getnothing's a radio set.
  radio: 'broadcast',
  // Lucide's is a video camera; getnothing's a video playing.
  video: 'video-camera',
};

function isIconName(set: ReadonlySet<string>, name: string): name is IconName {
  return set.has(name);
}

/**
 * The getnothing icon a stored name stands for, or null. A kebab name (`shopping-cart`) is getnothing's, as designs
 * and the picker store them now; a Pascal one (`ShoppingCart`) was picked from Lucide, so a name Lucide and getnothing
 * share but draw differently takes the icon that keeps its meaning.
 */
export function getnothingName(set: ReadonlySet<string>, name: string): IconName | null {
  if (isIconName(set, name)) return name;
  const kebab = iconName(name);
  const meant = own(SAME_NAME_OTHER_MEANING, kebab) ?? kebab;
  return isIconName(set, meant) ? meant : null;
}
