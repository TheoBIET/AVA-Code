import { describe, expect, it } from 'vitest';

import { iconComponent, iconName } from './iconNames';

describe('icon names', () => {
  it("turn Lucide's component names into the kebab names a design stores, and back", () => {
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
});
