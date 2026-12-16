import { COLUMN_COLOURS } from '@ava/ui/StatusIcon.tsx';

import type { Project, Property, PropertyOption, PropertyValues, Task } from './api';

/**
 * A project's own properties of its tasks and services, Notion-style (`properties.rs`): single and multi-selects. A
 * task also reads its services' values, read-only: the rollup, "Project (via services)". Values whose property or
 * option is gone (a teammate changed them) are ignored where they are read, as the backend does.
 */

type HasProperties = Pick<Project, 'properties'> | null | undefined;

/** The rollup's prefix, in filters (`via:<id>`) and groupings. */
export const VIA = 'via:';

export const propertiesOf = (project: HasProperties): Property[] => project?.properties ?? [];

/** What a property is called, its rollup "(via services)". */
export const propertyLabel = (property: Pick<Property, 'name'>, via = false): string =>
  via ? `${property.name} (via services)` : property.name;

/** The options picked, in the property's order: one at most for a single select. */
export function optionsOf(property: Property, ids: readonly string[] | undefined): PropertyOption[] {
  if (!ids?.length) return [];
  const picked = property.options.filter((o) => ids.includes(o.id));
  return property.type === 'select' ? picked.slice(0, 1) : picked;
}

/** The values that still mean something: of properties and options the project has, in their order. */
export function knownValues(project: HasProperties, values: PropertyValues | undefined): PropertyValues {
  const out: PropertyValues = {};
  for (const property of propertiesOf(project)) {
    const ids = optionsOf(property, values?.[property.id]).map((o) => o.id);
    if (ids.length) out[property.id] = ids;
  }
  return out;
}

/** The task's own values. */
export const valuesOf = (project: HasProperties, task: Pick<Task, 'properties'>): PropertyValues =>
  knownValues(project, task.properties);

/** The values of the task's services together: each property's options any of them has, read-only on the task. */
export function rollupOf(project: Pick<Project, 'properties' | 'services'>, task: Pick<Task, 'serviceIds'>) {
  const out: PropertyValues = {};
  const services = project.services.filter((s) => task.serviceIds.includes(s.id));
  for (const property of propertiesOf(project)) {
    const picked = new Set(services.flatMap((s) => s.properties?.[property.id] ?? []));
    // Every option a single select's services have, not one.
    const ids = property.options.filter((o) => picked.has(o.id)).map((o) => o.id);
    if (ids.length) out[property.id] = ids;
  }
  return out;
}

/** The option ids after a click on `option`: a single select takes it (or lets it go), a multi-select toggles it. */
export function toggled(property: Property, current: readonly string[], option: string): string[] {
  if (property.type === 'select') return current.includes(option) ? [] : [option];
  return current.includes(option) ? current.filter((id) => id !== option) : [...current, option];
}

/** The values with one property's set (cleared when empty). */
export function withValue(values: PropertyValues, propertyId: string, ids: string[]): PropertyValues {
  const next = { ...values };
  if (ids.length) next[propertyId] = ids;
  else delete next[propertyId];
  return next;
}

/**
 * Does the task pass the properties' filter? Each property: any of its options picked (`none`: no value); every
 * property given must pass. A `via:<id>` key reads the task's services.
 */
export function propertiesMatch(
  project: Pick<Project, 'properties' | 'services'>,
  task: Pick<Task, 'properties' | 'serviceIds'>,
  filter: Record<string, string[]> | undefined,
): boolean {
  if (!filter) return true;
  const own = valuesOf(project, task);
  let via: PropertyValues | null = null;
  return Object.entries(filter).every(([key, wanted]) => {
    if (!wanted.length) return true;
    const rollup = key.startsWith(VIA);
    const id = rollup ? key.slice(VIA.length) : key;
    if (rollup) via ??= rollupOf(project, task);
    const has = (rollup ? via : own)?.[id] ?? [];
    return wanted.some((w) => (w === 'none' ? has.length === 0 : has.includes(w)));
  });
}

/** How many properties the filter sets. */
export const propertyFilterCount = (filter: Record<string, string[]> | undefined): number =>
  Object.values(filter ?? {}).filter((list) => list.length > 0).length;

/** The property a filter or grouping key names (`<id>` or `via:<id>`), and whether it reads the rollup. */
export function propertyOfKey(project: HasProperties, key: string): { property: Property; via: boolean } | null {
  const via = key.startsWith(VIA);
  const id = via ? key.slice(VIA.length) : key;
  const property = propertiesOf(project).find((p) => p.id === id);
  return property ? { property, via } : null;
}

/** An option's colour as a text class: its own, or muted. */
export const optionColour = (option: Pick<PropertyOption, 'colour'>): string =>
  COLUMN_COLOURS.find((c) => c.id === option.colour)?.className ?? 'text-muted';

/** The colours an option can take, in the menu's order. */
export const OPTION_COLOURS = COLUMN_COLOURS;

/** A name no other item has: `name`, else `name 2`, `name 3`… */
export function uniqueName(name: string, taken: readonly { name: string }[]): string {
  let unique = name;
  for (let n = 2; taken.some((t) => t.name.toLowerCase() === unique.toLowerCase()); n++) unique = `${name} ${n}`;
  return unique;
}
