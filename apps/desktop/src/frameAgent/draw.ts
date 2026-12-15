// Drawing the SVG a capture makes of the page. WebKit says it has loaded, then decodes the images inside it on its own
// time: drawn at once they are missing, so it is drawn again until the picture stops changing.

export type Drawing = {
  /** Draws the picture and answers what tells it from the one before. */
  draw: () => number;
  now: () => number;
  wait: (ms: number) => Promise<void>;
};

const BETWEEN_MS = 150;
/** Two pictures alike can both be missing the same images: the first ones are never the last word. */
const MIN_DRAWS = 4;

/** Draws until `MIN_DRAWS` were made and the last two are alike, for at most `maxMs`. */
export async function drawUntilStable({ draw, now, wait }: Drawing, maxMs: number): Promise<void> {
  const start = now();
  let last = draw();
  for (let count = 1; now() - start < maxMs;) {
    await wait(BETWEEN_MS);
    const next = draw();
    count++;
    if (next === last && count >= MIN_DRAWS) return;
    last = next;
  }
}

/** A number for the pixels of a picture, read here and there: enough to see an image appear. */
export function fingerprint(pixels: ArrayLike<number>, step = 401): number {
  let hash = 0;
  for (let i = 0; i < pixels.length; i += step) hash = (hash * 31 + (pixels[i] ?? 0)) | 0;
  return hash;
}
