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
