import type { IconProps } from '@getnothing/icons';
import { Icon, type IconName } from '@getnothing/icons/dynamic';
import { Component, type ReactNode, useEffect, useState } from 'react';

import { iconComponent } from '@/lib/design/iconNames';
import { own } from '@/lib/design/own';
import { getnothingName, loadIconNames, loadLucideIcons } from '@/lib/iconSet';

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

/** Shows `fallback` instead of an icon whose chunk failed to load: one broken icon never takes the page with it. */
class IconBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * A getnothing icon by name, loaded on its own (`@getnothing/icons/dynamic`): `fallback` holds its place while it
 * loads and stands for it if its chunk fails.
 */
export function LoadedIcon({ name, fallback, ...props }: IconProps & { name: IconName; fallback: ReactNode }) {
  return (
    <IconBoundary key={name} fallback={fallback}>
      <Icon name={name} fallback={fallback} {...props} />
    </IconBoundary>
  );
}

/**
 * An icon chosen by name and stored (a design's icon node, a project's symbol): `@getnothing/icons`'s, loaded on its
 * own, or Lucide's for a name stored before getnothing that it lacks (`ShoppingCart` or `shopping-cart`). Until it
 * loads, an empty box of the same size holds its place; `missing` stands for a name neither knows, or an icon that
 * failed to load.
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
  if (gn) {
    return (
      <IconBoundary key={gn} fallback={missing ?? box}>
        <Icon name={gn} fallback={box} {...props} />
      </IconBoundary>
    );
  }
  if (gn === undefined || !lucide) return box;
  const Lucide = own(lucide, iconComponent(name));
  return Lucide ? <Lucide size={size} strokeWidth={strokeWidth} {...svg} /> : missing;
}
