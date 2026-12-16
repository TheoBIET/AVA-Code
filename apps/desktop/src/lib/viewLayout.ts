import { useCallback, useState } from 'react';

import type { ViewLayout } from './api';

/** A view in the order its user gave it, with whether the sidebar lists it. */
export type ViewSlot<T extends string = string> = { id: T; shown: boolean };

/**
 * Every view in the user's order, new views after the ones they placed. Without a layout, the default order and what
 * `autoHidden` says; with one, a view it does not place yet (added since) follows `autoHidden` too, while the views it
 * places keep what the user chose. The view they land on (`locked`) is always shown.
 */
export function arrangeViews<T extends string>(
  all: readonly T[],
  layout: ViewLayout | null | undefined,
  autoHidden: ReadonlySet<T>,
  locked: T,
): ViewSlot<T>[] {
  const known = new Set<string>(all);
  const placed = (layout?.order ?? []).filter((id): id is T => known.has(id));
  const order = [...new Set([...placed, ...all])];
  const isPlaced = new Set<string>(placed);
  return order.map((id) => ({
    id,
    shown: id === locked || (layout && isPlaced.has(id) ? !layout.hidden.includes(id) : !autoHidden.has(id)),
  }));
}

/**
 * Views of which some are add-ons: the core ones as `arrangeViews` places them (shown or hidden), and of the add-ons
 * only the ones `added`, always shown: an add-on is removed rather than hidden, and the others wait in the gallery.
 */
export function arrangeWithAddons<T extends string>(
  all: readonly T[],
  layout: ViewLayout | null | undefined,
  addons: ReadonlySet<T>,
  added: ReadonlySet<T>,
  locked: T,
): ViewSlot<T>[] {
  return arrangeViews(all, layout, new Set<T>(), locked)
    .filter((slot) => !addons.has(slot.id) || added.has(slot.id))
    .map((slot) => (addons.has(slot.id) ? { ...slot, shown: true } : slot));
}

/**
 * The add-ons of a place that never chose them (from before add-ons): the ones it lists today, as `arrangeViews` says
 * with what used to hide a view on its own (`autoHidden`), so it keeps every view it showed.
 */
export function addonsShown<T extends string>(
  all: readonly T[],
  layout: ViewLayout | null | undefined,
  autoHidden: ReadonlySet<T>,
  addons: ReadonlySet<T>,
  locked: T,
): T[] {
  return arrangeViews(all, layout, autoHidden, locked)
    .filter((slot) => slot.shown && addons.has(slot.id))
    .map((slot) => slot.id);
}

/**
 * The view to show in a place with `tab` open elsewhere: the same one, unless it is an add-on the place chose not to
 * have (`fallback` then). A place that never chose its add-ons (`null`) keeps any view.
 */
export function landingView<T extends string>(
  added: readonly string[] | null | undefined,
  addons: ReadonlySet<T>,
  tab: T,
  fallback: T,
): T {
  return added && addons.has(tab) && !added.includes(tab) ? fallback : tab;
}

/** The layout that saves what the slots say. */
export function layoutOf(slots: readonly ViewSlot[]): ViewLayout {
  return { order: slots.map((s) => s.id), hidden: slots.filter((s) => !s.shown).map((s) => s.id) };
}

/** The slots with `id` moved before (or, after) `target`; `target` null puts it last. */
export function moveSlot<S extends ViewSlot>(
  slots: readonly S[],
  id: string,
  target: string | null,
  after = false,
): S[] {
  const moving = slots.find((s) => s.id === id);
  if (!moving || id === target) return [...slots];
  const rest = slots.filter((s) => s.id !== id);
  const at = target === null ? rest.length : rest.findIndex((s) => s.id === target) + (after ? 1 : 0);
  return [...rest.slice(0, at), moving, ...rest.slice(at)];
}

/** The slots with `id` one place up or down among the shown ones. */
export function nudgeSlot<S extends ViewSlot>(slots: readonly S[], id: string, step: 1 | -1): S[] {
  const shown = slots.filter((s) => s.shown);
  const at = shown.findIndex((s) => s.id === id);
  const next = shown[at + step];
  if (at === -1 || !next) return [...slots];
  return moveSlot(slots, id, next.id, step === 1);
}

/**
 * The place ⌘⇧] (1) or ⌘⇧[ (-1) goes to from `at` among `count`, around the ends. From a view the list does not hold
 * (opened by ⌘K), the next is the first and the previous the last.
 */
export function stepIndex(at: number, step: 1 | -1, count: number): number {
  if (at === -1) return step === 1 ? 0 : count - 1;
  return (at + step + count) % count;
}

const HOME_VIEWS_KEY = 'ava.home.views';
const HOME_ADDONS_KEY = 'ava.home.addons';

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((x) => typeof x === 'string');
}

function savedHomeLayout(): ViewLayout | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HOME_VIEWS_KEY) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { order, hidden } = value as Partial<ViewLayout>;
    return strings(order) && strings(hidden) ? { order, hidden } : null;
  } catch {
    return null;
  }
}

/** Home's views as arranged, kept on this Mac like Home's other choices. */
export function useHomeLayout(): [ViewLayout | null, (next: ViewLayout | null) => void] {
  const [layout, set] = useState(savedHomeLayout);
  const save = useCallback((next: ViewLayout | null) => {
    if (next) localStorage.setItem(HOME_VIEWS_KEY, JSON.stringify(next));
    else localStorage.removeItem(HOME_VIEWS_KEY);
    set(next);
  }, []);
  return [layout, save];
}

function savedHomeAddons(): string[] | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HOME_ADDONS_KEY) ?? 'null');
    return strings(value) ? value : null;
  } catch {
    return null;
  }
}

/** Home's add-ons, kept on this Mac like its layout; `null` until the user first adds or removes one. */
export function useHomeAddons(): [string[] | null, (next: string[]) => void] {
  const [addons, set] = useState(savedHomeAddons);
  const save = useCallback((next: string[]) => {
    localStorage.setItem(HOME_ADDONS_KEY, JSON.stringify(next));
    set(next);
  }, []);
  return [addons, save];
}
