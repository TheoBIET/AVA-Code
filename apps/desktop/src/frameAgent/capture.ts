export const MAX_CAPTURE_SIDE = 4096;

/** The pixel ratio for a capture: the requested one, lowered so no side passes `maxSide`. */
export function captureScale(width: number, height: number, ratio: number, maxSide = MAX_CAPTURE_SIDE): number {
  if (!(ratio > 0) || !Number.isFinite(ratio)) ratio = 1;
  const longest = Math.max(width, height) * ratio;
  if (!(longest > maxSide)) return ratio;
  return maxSide / Math.max(width, height);
}

/** Why an element cannot be captured, or null when it can. */
export function cannotCapture(box: {
  width: number;
  height: number;
  display: string;
  visibility: string;
}): string | null {
  if (box.display === 'none' || box.visibility === 'hidden' || box.visibility === 'collapse') {
    return 'The element is hidden.';
  }
  if (!(box.width > 0) || !(box.height > 0)) return `The element has no size (${box.width}×${box.height}).`;
  return null;
}

/**
 * The computed properties a capture copies onto its clone. WebKit (Safari 26 and later) folds the radii and the
 * `corner-*-shape` longhands into a `corner: 10px superellipse(1)` shorthand that it cannot read back, so the clone
 * loses its rounded corners: the shapes stay out, and the radii come through as `border-radius`.
 */
export function copiedStyles(names: Iterable<string>): string[] {
  return Array.from(names).filter((name) => !/^corner-.*-shape$/.test(name));
}
