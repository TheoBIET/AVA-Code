import meta from '@getnothing/icons/metadata.json';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getnothingName } from './iconSet';

const names = new Set(meta.map((i) => i.name));

describe('stored icon names', () => {
  it('take a getnothing name as it is', () => {
    expect(getnothingName(names, 'shopping-cart')).toBe('shopping-cart');
    expect(getnothingName(names, 'list')).toBe('list');
  });

  it('read a symbol picked from Lucide as the getnothing icon of the same name', () => {
    expect(getnothingName(names, 'Rocket')).toBe('rocket');
    expect(getnothingName(names, 'ShoppingCart')).toBe('shopping-cart');
    expect(getnothingName(names, 'Sparkles')).toBeNull();
  });

  it('keep the meaning of a Lucide name getnothing draws as something else', () => {
    expect(getnothingName(names, 'List')).toBe('list-bullets');
    expect(getnothingName(names, 'Nut')).toBe('acorn');
    expect(getnothingName(names, 'Video')).toBe('video-camera');
    expect(getnothingName(names, 'Radio')).toBe('broadcast');
    expect(getnothingName(names, 'ChartBar')).toBe('chart-bar-horizontal');
    expect(getnothingName(names, 'AlignCenterHorizontal')).toBe('align-center-vertical');
    expect(getnothingName(names, 'AlignCenterVertical')).toBe('align-center-horizontal');
  });

  it('never read a name off Object.prototype', () => {
    expect(getnothingName(names, 'Constructor')).toBeNull();
  });
});

describe('icon sets that fail to load', () => {
  afterEach(() => {
    vi.doUnmock('lucide-react');
    vi.resetModules();
  });

  it('give null, then load on the next call', async () => {
    vi.resetModules();
    vi.doMock('lucide-react', () => {
      throw new Error('chunk failed');
    });
    const first = await import('./iconSet');
    expect(await first.loadLucideIcons()).toBeNull();
    vi.doUnmock('lucide-react');
    const icons = await first.loadLucideIcons();
    expect(icons?.Rocket).toBeDefined();
  });
});
