import { readFileSync } from 'node:fs';

import meta from '@getnothing/icons/metadata.json';
import { describe, expect, it } from 'vitest';

import { iconComponent, iconName, iconVariant } from './iconNames';

describe('icon names', () => {
  it('turn component names into the kebab names a design stores, and back', () => {
    for (const [component, name] of [
      ['ArrowRight', 'arrow-right'],
      ['ALargeSmall', 'a-large-small'],
      ['Grid2x2', 'grid2x2'],
      ['Star', 'star'],
    ]) {
      expect(iconName(component ?? '')).toBe(name);
      expect(iconComponent(name ?? '')).toBe(component);
    }
  });

  it('read names written with other separators', () => {
    expect(iconComponent('arrow_right')).toBe('ArrowRight');
    expect(iconComponent('grid-2x2')).toBe('Grid2x2');
  });

  it("give getnothing's component names, `Icon` after", () => {
    for (const { name, componentName } of meta) expect(`${iconComponent(name)}Icon`).toBe(componentName);
  });

  it("keep the backend's list of getnothing names (its code export) in step with the package", () => {
    const listed = readFileSync(new URL('../../../src-tauri/src/design/icon_names.txt', import.meta.url), 'utf8');
    expect(listed).toBe(
      `${meta
        .map((i) => i.name)
        .sort()
        .join('\n')}\n`,
    );
  });

  it('take the getnothing style closest to a stroke width', () => {
    expect(iconVariant(undefined)).toBe('regular');
    expect(iconVariant(0.5)).toBe('thin');
    expect(iconVariant(1)).toBe('light');
    expect(iconVariant(1.5)).toBe('regular');
    expect(iconVariant(2)).toBe('bold');
    expect(iconVariant(3)).toBe('bold');
  });
});
