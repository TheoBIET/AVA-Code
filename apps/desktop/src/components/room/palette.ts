import { createContext, useContext, useEffect, useState } from 'react';
import { Color, SRGBColorSpace } from 'three';

/**
 * Resolve the app tokens once per theme change into matte scene materials. Mixing happens in sRGB, as the eye sees it:
 * every material is the theme's base surface pushed towards one token, so light and dark rooms keep the same identity.
 */
function readPalette() {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => new Color(style.getPropertyValue(`--ava-${name}`).trim()).convertLinearToSRGB();
  const panel = token('panel');
  const fg = token('fg');
  const dark = panel.r * 0.299 + panel.g * 0.587 + panel.b * 0.114 < 0.3;
  const hex = (c: Color) => `#${new Color().setRGB(c.r, c.g, c.b, SRGBColorSpace).getHexString()}`;
  const mix = (a: Color, b: Color, amount: number) => hex(a.clone().lerp(b, amount));
  // Light rooms sit a step below white so lit tops do not burn out; dark rooms a step above the panel.
  const base = panel.clone().lerp(fg, dark ? 0.13 : 0.05);
  /** `base` pushed towards a token: `light` in light themes, `dark` in dark ones. */
  const tint = (name: string, light: number, darkAmount = light) => mix(base, token(name), dark ? darkAmount : light);
  return {
    dark,
    accent: hex(token('accent')),
    island: tint('muted', 0.42, 0.12),
    corridor: tint('muted', 0.14, 0.08),
    wall: tint('fg', 0.02, 0.12),
    floor: {
      desks: tint('accent', 0.13, 0.22),
      library: tint('warning', 0.13, 0.16),
      lab: tint('success', 0.12, 0.16),
      dorm: tint('accent', 0.08, 0.14),
      launchpad: tint('warning', 0.07, 0.1),
    },
    wood: tint('warning', 0.42, 0.42),
    shelf: tint('warning', 0.3, 0.3),
    fabric: tint('accent', 0.55, 0.55),
    fabricWarm: tint('accent', 0.32, 0.4),
    bench: tint('muted', 0.25, 0.25),
    glass: tint('accent', 0.22, 0.3),
    liquid: tint('success', 0.6),
    // Screens are dark glass in both themes, as monitors are when off.
    screen: dark ? hex(token('window')) : mix(fg, base, 0.22),
    screenOn: tint('accent', 0.7),
    plant: tint('success', 0.62, 0.6),
    leaf: tint('success', 0.45, 0.45),
    pot: tint('warning', 0.12, 0.2),
    beds: ['accent', 'success', 'warning', 'muted'].map((name) => tint(name, 0.5, 0.45)),
    cushion: tint('warning', 0.08, 0.3),
    rug: tint('muted', 0.1, 0.06),
    metal: tint('muted', 0.42, 0.42),
    rocket: tint('fg', 0, 0.55),
    rocketAccent: tint('accent', 0.5),
    hazard: tint('warning', 0.65),
    flame: tint('warning', 0.8),
    books: ['accent', 'success', 'warning', 'muted', 'danger'].map((name) => tint(name, 0.55, 0.5)),
    paper: tint('warning', 0.06, 0.5),
    lamp: '#ffffff',
    lampShade: tint('warning', 0.1, 0.7),
  };
}

export type Palette = ReturnType<typeof readPalette>;
export const PaletteContext = createContext<Palette | null>(null);

export function usePalette(): Palette {
  const palette = useContext(PaletteContext);
  if (!palette) throw new Error('Room materials need a palette');
  return palette;
}

export function useRoomPalette(): Palette {
  const [palette, setPalette] = useState(readPalette);
  useEffect(() => {
    const update = () => setPalette(readPalette());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true });
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    query.addEventListener('change', update);
    return () => {
      observer.disconnect();
      query.removeEventListener('change', update);
    };
  }, []);
  return palette;
}
