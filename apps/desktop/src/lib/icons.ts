import type { IconDefaults, IconProps } from '@getnothing/icons';
import type { ComponentType } from 'react';

/**
 * An icon held as a value (a tab's, a menu item's, a status's): a `@getnothing/icons` component, or one drawn the same
 * way (`lib/brandIcons.tsx`). The few Lucide icons getnothing has no equivalent for fit it too.
 */
export type IconComponent = ComponentType<IconProps>;

/**
 * AVA's icons, set once for every React root (`IconProvider`): 24 px unless a class or `size` says otherwise, as
 * Lucide's were, and bold, the style closest to Lucide's 2 px strokes (regular reads lighter; a place that drew Lucide
 * thinner asks for regular).
 */
export const ICON_DEFAULTS: IconDefaults = { variant: 'bold', size: 24 };
