/** Hues in OKLCH; `auto` takes one from the project id, `gray` has no chroma. */
export const COLORS: { id: string; label: string; hue: number | null }[] = [
  { id: 'auto', label: 'Automatic', hue: null },
  { id: 'gray', label: 'Gray', hue: -1 },
  { id: 'red', label: 'Red', hue: 25 },
  { id: 'orange', label: 'Orange', hue: 60 },
  { id: 'yellow', label: 'Yellow', hue: 95 },
  { id: 'green', label: 'Green', hue: 150 },
  { id: 'teal', label: 'Teal', hue: 195 },
  { id: 'blue', label: 'Blue', hue: 255 },
  { id: 'purple', label: 'Purple', hue: 300 },
  { id: 'pink', label: 'Pink', hue: 350 },
];

/** The colour, mixed into the panel at `share` percent: the same mix in light and dark. */
export function inkFor(color: string, seed: string): (share: number) => string {
  const choice = COLORS.find((c) => c.id === color)?.hue ?? null;
  const hue = choice ?? Math.round(mulberry32(fnv1a(seed))() * 360);
  const chroma = choice === -1 ? 0 : 0.11;
  return (share) => `color-mix(in oklch, oklch(0.62 ${chroma} ${Math.max(hue, 0)}) ${share}%, var(--color-panel))`;
}

/** FNV-1a: a string's 32-bit hash, the seed of the random draws below. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** A small seeded random number generator: the same seed gives the same banner. */
export function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
