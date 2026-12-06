import { beforeAll, describe, expect, it } from 'vitest';
import essentiaPkg from 'essentia.js';
import type { EssentiaInstance } from './essentiaTypes';
import { computeChroma, hpssInPlace } from './chroma';
import { midiToHz } from './testSynth';

let essentia: EssentiaInstance;
beforeAll(() => {
  essentia = new essentiaPkg.Essentia(essentiaPkg.EssentiaWASM) as EssentiaInstance;
});

/** Sustained harmonic tones (1/k partials), optionally detuned. */
function tones(midis: number[], seconds: number, cents = 0, sr = 44100): Float32Array {
  const x = new Float32Array(Math.round(seconds * sr));
  const det = Math.pow(2, cents / 1200);
  for (const m of midis) {
    const f = midiToHz(m) * det;
    for (let k = 1; k <= 6; k++) {
      const w = (2 * Math.PI * f * k) / sr;
      for (let i = 0; i < x.length; i++) x[i] += (0.05 / k) * Math.sin(w * i);
    }
  }
  return x;
}

const argmax = (a: ArrayLike<number>) => {
  let b = 0;
  for (let i = 1; i < a.length; i++) if (a[i] > a[b]) b = i;
  return b;
};

describe('computeChroma', () => {
  it.each([0, -35, 20])('estimates global tuning (%i cents) and puts a C major chord on C, E, G', (cents) => {
    const x = tones([36, 48, 52, 55, 60, 64], 3, cents); // C2 in the bass
    const c = computeChroma(essentia, x, 44100, { hopSize: 4096 });
    expect(c.tuningSemitones * 100).toBeGreaterThan(cents - 6);
    expect(c.tuningSemitones * 100).toBeLessThan(cents + 6);
    const mid = Math.floor(c.nFrames / 2);
    const t = c.treble.subarray(mid * 12, mid * 12 + 12);
    const top3 = [...t].map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, 3).map((p) => p[1]).sort((a, b) => a - b);
    expect(top3).toEqual([0, 4, 7]);
    expect(argmax(c.bass.subarray(mid * 12, mid * 12 + 12))).toBe(0);
  });

  it('NNLS moves harmonic energy back to the fundamental (a single C4 note reads as C, little G)', () => {
    const x = tones([60], 2);
    const nn = computeChroma(essentia, x, 44100, { hopSize: 4096, nnls: true });
    const lin = computeChroma(essentia, x, 44100, { hopSize: 4096, nnls: false });
    const mid = Math.floor(nn.nFrames / 2) * 12;
    const ratio = (c: Float32Array) => c[mid + 7] / c[mid + 0];
    expect(ratio(nn.treble)).toBeLessThan(ratio(lin.treble));
    expect(ratio(nn.treble)).toBeLessThan(0.2);
  });

  it('handles silence (all-zero chroma, zero RMS)', () => {
    const c = computeChroma(essentia, new Float32Array(44100), 44100, { hopSize: 4096 });
    expect(c.treble.every((v) => v === 0)).toBe(true);
    expect(c.rms.every((v) => v === 0)).toBe(true);
  });
});

describe('hpssInPlace', () => {
  it('keeps a sustained partial and damps a one-frame broadband hit', () => {
    const nF = 21;
    const nB = 30;
    const S = new Float32Array(nF * nB);
    for (let t = 0; t < nF; t++) S[t * nB + 10] = 1; // sustained
    for (let b = 0; b < nB; b++) S[10 * nB + b] += 1; // drum hit at frame 10
    hpssInPlace(S, nF, nB, 4, 4);
    expect(S[5 * nB + 10]).toBeGreaterThan(0.9);
    expect(S[10 * nB + 20]).toBeLessThan(0.1);
  });
});
