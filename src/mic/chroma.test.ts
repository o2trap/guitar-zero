import { describe, expect, it } from 'vitest';
import { analyzeChroma, computeChroma } from './chroma';
import { addNoise, midiToHz, synthStrum } from './guitarSynth';

const sr = 48000;

function tone(midi: number[], seconds = 0.17, harmonics = 5): Float32Array {
  const n = Math.round(seconds * sr);
  const out = new Float32Array(n);
  for (const m of midi) {
    const f = midiToHz(m);
    for (let h = 1; h <= harmonics; h++) {
      for (let i = 0; i < n; i++) out[i] += (0.3 / h) * Math.sin((2 * Math.PI * f * h * i) / sr);
    }
  }
  return out;
}

const argmax = (v: Float32Array) => v.reduce((b, x, i) => (x > v[b] ? i : b), 0);

describe('computeChroma', () => {
  it('maps single notes (incl. low E at 82 Hz) to their pitch class', () => {
    for (const m of [40, 45, 50, 55, 57, 59, 64, 69, 76]) {
      const c = computeChroma(tone([m]), sr);
      expect(c).toHaveLength(12);
      expect(argmax(c)).toBe(m % 12);
      expect(Math.max(...c)).toBeCloseTo(1, 6);
    }
  });

  it('a strummed C chord has C, E, G as its strongest classes', () => {
    const s = synthStrum('C', sr, { seed: 3, duration: 0.3 })!;
    const c = computeChroma(s.subarray(Math.round(0.03 * sr), Math.round(0.2 * sr)), sr);
    const top = Array.from(c).map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 3).map((x) => x[1]).sort((a, b) => a - b);
    expect(top).toEqual([0, 4, 7]);
  });

  it('silence → zeros; white noise → ~no tonal content', () => {
    expect(Array.from(computeChroma(new Float32Array(8192), sr))).toEqual(new Array(12).fill(0));
    const n = addNoise(new Float32Array(8192), 0.1, 9);
    const a = analyzeChroma(n, sr);
    expect(a.tonalness).toBeLessThan(0.05);
    expect(a.rms).toBeGreaterThan(0.09);
  });

  it('a chord over noise stays tonal', () => {
    const s = synthStrum('G', sr, { seed: 4, duration: 0.3, velocity: 0.3 })!;
    addNoise(s, 0.01, 2);
    const a = analyzeChroma(s.subarray(Math.round(0.03 * sr), Math.round(0.2 * sr)), sr);
    expect(a.tonalness).toBeGreaterThan(0.4);
    expect(argmax(a.bass)).toBe(7); // low G is the lowest string
  });
});
