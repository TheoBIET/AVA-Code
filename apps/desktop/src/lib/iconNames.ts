import type { IconVariant } from '@getnothing/icons';

/*
 * Icon names: a design stores `@getnothing/icons` names in kebab case (`arrow-right`), as its metadata writes them;
 * the React components are in Pascal case with `Icon` after (`ArrowRightIcon`). Designs made before getnothing hold
 * Lucide names, kebab too; Lucide's components have no suffix (`ArrowRight`). Pure.
 */

/** `arrow-right` (or `arrow_right`, `ArrowRight`) in Pascal case: `ArrowRight`, Lucide's component. */
export function iconComponent(name: string): string {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
}

/** A component's name as a design stores it: `ArrowRight` is `arrow-right`. */
export function iconName(component: string): string {
  return component
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

/**
 * The getnothing style closest to a stroke width on a 24 px grid (`iconStroke`): its outlines are drawn, not stroked,
 * at about 0.75 (thin), 1.1 (light), 1.5 (regular) and 2.25 (bold). No stroke is regular.
 */
export function iconVariant(stroke: number | undefined): IconVariant {
  if (stroke === undefined) return 'regular';
  if (stroke < 0.94) return 'thin';
  if (stroke < 1.31) return 'light';
  if (stroke < 1.88) return 'regular';
  return 'bold';
}
