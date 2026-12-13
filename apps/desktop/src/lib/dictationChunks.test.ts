import { describe, expect, it } from 'vitest';

import { levelOf, splitAtSilence } from './dictationChunks';

const RATE = 100;

/** Speech-like noise, with silence over `[from, to)` seconds. */
function recording(seconds: number, silences: [number, number][] = []): Float32Array {
  const samples = new Float32Array(seconds * RATE);
  for (let i = 0; i < samples.length; i++) {
    const t = i / RATE;
    const silent = silences.some(([from, to]) => t >= from && t < to);
    samples[i] = silent ? 0 : Math.sin(i * 1.3) * 0.5;
  }
  return samples;
}

describe('splitAtSilence', () => {
  it('keeps a short recording whole', () => {
    const samples = recording(42);
    const pieces = splitAtSilence(samples, RATE);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]?.length).toBe(samples.length);
  });

  it('cuts a long recording in its silence before the limit', () => {
    const samples = recording(500, [[290, 291]]);
    const pieces = splitAtSilence(samples, RATE);
    expect(pieces).toHaveLength(2);
    const cut = (pieces[0]?.length ?? 0) / RATE;
    expect(cut).toBeGreaterThanOrEqual(290);
    expect(cut).toBeLessThanOrEqual(291);
  });

  it('makes no piece over the maximum and loses no sample', () => {
    const samples = recording(1900);
    const pieces = splitAtSilence(samples, RATE);
    expect(pieces.length).toBeGreaterThanOrEqual(7);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(300 * RATE);
    expect(pieces.reduce((n, p) => n + p.length, 0)).toBe(samples.length);
  });
});

describe('levelOf', () => {
  it('is 0 for silence and up to 1 for loud sound', () => {
    expect(levelOf(new Float32Array(10))).toBe(0);
    expect(levelOf(new Float32Array(10).fill(1))).toBe(1);
    expect(levelOf([])).toBe(0);
  });
});
