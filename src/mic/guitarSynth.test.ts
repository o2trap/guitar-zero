import { describe, expect, it } from 'vitest';
import { FFT, hann } from './fft';
import { renderStrums, shapeMidi, synthStrum } from './guitarSynth';
import { chordShape } from '../game/chordShapes';

const sr = 48000;

function peakHz(x: Float32Array, minHz: number, maxHz: number): number {
  const n = 1 << 15;
  const mag = new FFT(n).magnitude(x.subarray(0, n), hann(Math.min(n, x.length)));
  let best = 0;
  let bk = 0;
  for (let k = Math.floor((minHz * n) / sr); k < (maxHz * n) / sr; k++) if (mag[k] > best) { best = mag[k]; bk = k; }
  const a = Math.log(mag[bk - 1]), b = Math.log(mag[bk]), g = Math.log(mag[bk + 1]);
  return ((bk + (0.5 * (a - g)) / (a - 2 * b + g)) * sr) / n;
}

describe('guitarSynth', () => {
  it('is deterministic for a seed and different across seeds', () => {
    const a = synthStrum('Am', sr, { seed: 7, duration: 0.5 })!;
    const b = synthStrum('Am', sr, { seed: 7, duration: 0.5 })!;
    const c = synthStrum('Am', sr, { seed: 8, duration: 0.5 })!;
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(Math.max(...a.map(Math.abs))).toBeCloseTo(0.5, 5);
  });

  it('tunes strings accurately (single low E, A, high e within 10 cents)', () => {
    for (const [frets, hz] of [
      [[0, -1, -1, -1, -1, -1], 82.41],
      [[-1, 0, -1, -1, -1, -1], 110],
      [[-1, -1, -1, -1, -1, 3], 392],
    ] as const) {
      const shape = { name: 'x', frets: [...frets] as [number, number, number, number, number, number], fingers: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number], baseFret: 1 };
      const s = synthStrum(shape, sr, { seed: 1, duration: 1, detuneCents: 0, body: false })!;
      const f = peakHz(s, hz * 0.8, hz * 1.2);
      expect(Math.abs(1200 * Math.log2(f / hz))).toBeLessThan(10);
    }
  });

  it('uses the absolute shapes from chordShapes', () => {
    expect(shapeMidi(chordShape('C')!)).toEqual([48, 52, 55, 60, 64]);
    expect(shapeMidi(chordShape('F')!)).toEqual([41, 48, 53, 57, 60, 65]);
    expect(synthStrum('N', sr)).toBeNull();
  });

  it('starts at sample 0 and spreads strings over spreadMs', () => {
    const s = synthStrum('E', sr, { seed: 2, spreadMs: 40, duration: 0.2, body: false })!;
    expect(Math.abs(s[0]) + Math.abs(s[1]) + Math.abs(s[2])).toBeGreaterThan(0);
    // Energy keeps arriving over the spread: 30–40 ms has more new attack energy than pure decay would give.
    const e = (a: number, b: number) => s.subarray(Math.round(a * sr), Math.round(b * sr)).reduce((x, v) => x + v * v, 0);
    expect(e(0.035, 0.045)).toBeGreaterThan(e(0, 0.01) * 0.5);
  });

  it('renders a sequence at the requested times', () => {
    const out = renderStrums([{ time: 0.5, chord: 'G' }, { time: 1, chord: 'D', direction: 'up' }], sr, { duration: 2, seed: 3 });
    expect(out.length).toBe(2 * sr);
    expect(out.subarray(0, Math.round(0.499 * sr)).every((v) => v === 0)).toBe(true);
    expect(Math.abs(out[Math.round(0.5 * sr) + 2])).toBeGreaterThan(0);
  });
});
