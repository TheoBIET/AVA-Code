import type { IconName } from '@getnothing/icons/dynamic';
import type { LucideIcon } from 'lucide-react';

/*
 * The icon sets an icon picked by name comes from (a design's icon node, a project's or a service's symbol), loaded
 * the first time one is needed, never in the main chunk: `@getnothing/icons`'s metadata (names, categories, tags),
 * and Lucide's icons, which drew these before and still draw a stored name getnothing lacks.
 */

/** One getnothing icon, as its `metadata.json` describes it. */
export type IconMeta = { name: IconName; componentName: string; category: string; tags: string[] };

let meta: Promise<IconMeta[]> | null = null;
/** getnothing's icons, in its order. */
export function loadIconMeta(): Promise<IconMeta[]> {
  // The package's own list of its icons: every name in it is one of its `IconName`s.
  meta ??= import('@getnothing/icons/metadata.json').then((m) => m.default as IconMeta[]);
  return meta;
}

let names: Promise<Set<string>> | null = null;
/** getnothing's icon names (`shopping-cart`). */
export function loadIconNames(): Promise<ReadonlySet<string>> {
  names ??= loadIconMeta().then((all) => new Set(all.map((i) => i.name)));
  return names;
}

let lucide: Promise<Record<string, LucideIcon>> | null = null;
/** Lucide's icons by component name (`ShoppingCart`), for names stored before getnothing. */
export function loadLucideIcons(): Promise<Record<string, LucideIcon>> {
  lucide ??= import('lucide-react').then((m) => m.icons);
  return lucide;
}
