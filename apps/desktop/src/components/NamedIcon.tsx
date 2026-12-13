import type { IconProps } from '@getnothing/icons';
import { Icon, type IconName } from '@getnothing/icons/dynamic';
import { type ReactNode, useEffect, useState } from 'react';

import { iconComponent, iconName } from '@/lib/design/iconNames';
import { own } from '@/lib/design/own';
import { loadIconNames, loadLucideIcons } from '@/lib/iconSet';

function useLoaded<T>(load: (() => Promise<T>) | null): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    void load?.().then((v) => live && setValue(() => v));
    return () => {
      live = false;
    };
  }, [load]);
  return value;
}

function isIconName(names: ReadonlySet<string>, name: string): name is IconName {
  return names.has(name);
}

/** The getnothing icon a stored name stands for, as is or in kebab case (`ShoppingCart`), or null. */
function getnothingName(names: ReadonlySet<string>, name: string): IconName | null {
  if (isIconName(names, name)) return name;
  const kebab = iconName(name);
  return isIconName(names, kebab) ? kebab : null;
}

/**
 * An icon chosen by name and stored (a design's icon node, a project's symbol): `@getnothing/icons`'s, loaded on its
 * own, or Lucide's for a name stored before getnothing that it lacks (`ShoppingCart` or `shopping-cart`). Until it
 * loads, an empty box of the same size holds its place; `missing` stands for a name neither knows.
 */
export function NamedIcon({
  name,
  missing = null,
  strokeWidth,
  ...props
}: Omit<IconProps, 'strokeWidth'> & {
  name: string;
  missing?: ReactNode;
  /** Lucide's stroke, for an icon drawn by Lucide. */
  strokeWidth?: number;
  [data: `data-${string}`]: string | undefined;
}) {
  const names = useLoaded(loadIconNames);
  const gn = names ? getnothingName(names, name) : undefined;
  const lucide = useLoaded(gn === null ? loadLucideIcons : null);
  const { size, variant: _variant, title: _title, ...svg } = props;
  const box = <svg viewBox="0 0 24 24" width={size ?? '1em'} height={size ?? '1em'} aria-hidden {...svg} />;
  if (gn) return <Icon name={gn} fallback={box} {...props} />;
  if (gn === undefined || !lucide) return box;
  const Lucide = own(lucide, iconComponent(name));
  return Lucide ? <Lucide size={size} strokeWidth={strokeWidth} {...svg} /> : missing;
}
