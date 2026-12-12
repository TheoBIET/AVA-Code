/*
 * Icon names: a design stores Lucide icons in kebab case (`arrow-right`), as Lucide's own site writes them; the React
 * components are in Pascal case (`ArrowRight`). Pure.
 */

/** `arrow-right` (or `arrow_right`) is Lucide's `ArrowRight`. */
export function iconComponent(name: string): string {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
}

/** Lucide's `ArrowRight` as a design stores it: `arrow-right`. */
export function iconName(component: string): string {
  return component
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}
