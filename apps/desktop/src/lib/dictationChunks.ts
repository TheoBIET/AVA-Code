/**
 * A long recording in pieces whisper takes one at a time: none longer than `max` samples, each cut in the quietest
 * stretch just before its limit, so no word is split in two. Dictation has no maximum length; only its pieces do.
 */
export function splitAtSilence(
  samples: Float32Array,
  rate: number,
  { maxSeconds = 300, searchSeconds = 20, windowSeconds = 0.5 } = {},
): Float32Array[] {
  const max = Math.max(1, Math.floor(maxSeconds * rate));
  const window = Math.max(1, Math.floor(windowSeconds * rate));
  const search = Math.min(max - window, Math.floor(searchSeconds * rate));
  const pieces: Float32Array[] = [];
  let start = 0;
  while (samples.length - start > max) {
    const cut = quietestCut(samples, start + max - Math.max(0, search), start + max, window);
    pieces.push(samples.subarray(start, cut));
    start = cut;
  }
  if (start < samples.length) pieces.push(samples.subarray(start));
  return pieces;
}

/**
 * Where to cut between `from` and `to`: the middle of the quietest `window` there (the lowest energy), stepping half a
 * window at a time. Never past `to`, never at or before `from` when there is room.
 */
function quietestCut(samples: Float32Array, from: number, to: number, window: number): number {
  if (to - from < window) return to;
  const step = Math.max(1, Math.floor(window / 2));
  let best = to;
  let quietest = Infinity;
  for (let at = from; at + window <= to; at += step) {
    let energy = 0;
    for (let i = at; i < at + window; i++) {
      const s = samples[i] ?? 0;
      energy += s * s;
    }
    if (energy < quietest) {
      quietest = energy;
      best = at + Math.floor(window / 2);
    }
  }
  return Math.min(to, Math.max(from + 1, best));
}

/** The loudness of a stretch of samples, 0 to 1 (root mean square, lifted so speech reads well on a meter). */
export function levelOf(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / samples.length);
  return Math.min(1, Math.sqrt(rms) * 1.6);
}
