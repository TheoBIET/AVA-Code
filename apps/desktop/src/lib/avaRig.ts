/**
 * The pointer, relayed to AVA where the page does not see it: the desktop companion's window lets clicks through, so
 * it hears of the cursor from the app (`companion-cursor`) and passes it on as this window event, `[x, y]` in page
 * pixels.
 */
export const AVA_POINTER = 'ava-pointer';

const centers = new Map<string, Promise<[number, number]>>();

/** Where the eyes are on their canvas, as fractions: the middle of what the picture draws. The eyes pivot on it. */
export function eyeCenter(url: string): Promise<[number, number]> {
  let found = centers.get(url);
  if (!found) {
    found = measure(url).catch(() => [0.5, 0.6]);
    centers.set(url, found);
  }
  return found;
}

async function measure(url: string): Promise<[number, number]> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const side = 96;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [0.5, 0.6];
  context.drawImage(image, 0, 0, side, side);
  const { data } = context.getImageData(0, 0, side, side);
  let [left, top, right, bottom] = [side, side, -1, -1];
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      if ((data[(y * side + x) * 4 + 3] ?? 0) < 64) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) return [0.5, 0.6];
  return [(left + right + 1) / 2 / side, (top + bottom + 1) / 2 / side];
}
