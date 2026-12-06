import { describe, expect, it } from 'vitest';
import { estimateLatency } from './calibration';
import { makeRng } from './guitarSynth';

/** Clicks every `period` s; onsets = click + offset + Gaussian-ish jitter, with some outliers/misses. */
function scenario(opts: { n: number; period: number; offsetMs: number; jitterMs: number; outliers?: number; missEvery?: number; seed?: number }) {
  const rng = makeRng(opts.seed ?? 1);
  const gauss = () => (rng() + rng() + rng() + rng() - 2) * Math.sqrt(3); // ~N(0,1)
  const clicks = Array.from({ length: opts.n }, (_, i) => 10 + i * opts.period);
  const onsets: number[] = [];
  clicks.forEach((c, i) => {
    if (opts.missEvery && i % opts.missEvery === opts.missEvery - 1) return;
    onsets.push(c + (opts.offsetMs + gauss() * opts.jitterMs) / 1000);
  });
  for (let k = 0; k < (opts.outliers ?? 0); k++) onsets.push(10 + rng() * opts.n * opts.period);
  return { clicks, onsets: onsets.sort((a, b) => a - b) };
}

describe('estimateLatency', () => {
  it('120 ms offset with jitter, outliers and missed clicks → 120 ± 5 ms, ok', () => {
    const { clicks, onsets } = scenario({ n: 16, period: 0.5, offsetMs: 120, jitterMs: 8, outliers: 4, missEvery: 5, seed: 3 });
    const r = estimateLatency(clicks, onsets);
    console.log(`[calibration] offset ${r.offsetMs.toFixed(1)} ms, jitter ${r.jitterMs.toFixed(1)} ms, matched ${r.matched}/${clicks.length}, ok ${r.ok}`);
    expect(Math.abs(r.offsetMs - 120)).toBeLessThanOrEqual(5);
    expect(r.ok).toBe(true);
    expect(r.matched).toBeGreaterThanOrEqual(10);
    expect(r.jitterMs).toBeGreaterThan(2);
    expect(r.jitterMs).toBeLessThan(15);
  });

  it('works when the latency is close to half the click period (no nearest-click ambiguity)', () => {
    // 100 bpm clicks (600 ms) with a 280 ms latency: naive nearest-click would pick the next click for some.
    const { clicks, onsets } = scenario({ n: 12, period: 0.6, offsetMs: 280, jitterMs: 15, seed: 5 });
    const r = estimateLatency(clicks, onsets);
    expect(Math.abs(r.offsetMs - 280)).toBeLessThanOrEqual(8);
    expect(r.ok).toBe(true);
  });

  it('handles early players (negative offset) and many seeds', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const off = -40 + seed * 12;
      const { clicks, onsets } = scenario({ n: 16, period: 0.5, offsetMs: off, jitterMs: 5, outliers: 2, seed });
      const r = estimateLatency(clicks, onsets);
      expect(Math.abs(r.offsetMs - off), `seed ${seed}`).toBeLessThanOrEqual(5);
      expect(r.ok).toBe(true);
    }
  });

  it('too few matches → ok false', () => {
    const { clicks, onsets } = scenario({ n: 16, period: 0.5, offsetMs: 120, jitterMs: 5, seed: 7 });
    const r = estimateLatency(clicks, onsets.slice(0, 4));
    expect(r.ok).toBe(false);
    expect(r.matched).toBeLessThanOrEqual(4);
    expect(estimateLatency(clicks, []).ok).toBe(false);
    expect(estimateLatency([], onsets).ok).toBe(false);
  });

  it('random strumming unrelated to the clicks → ok false', () => {
    const rng = makeRng(11);
    const clicks = Array.from({ length: 16 }, (_, i) => 10 + i * 0.5);
    const onsets = Array.from({ length: 16 }, () => 10 + rng() * 8);
    const r = estimateLatency(clicks, onsets);
    expect(r.ok).toBe(false);
  });

  it('huge jitter → ok false', () => {
    const { clicks, onsets } = scenario({ n: 16, period: 0.8, offsetMs: 100, jitterMs: 60, seed: 9 });
    expect(estimateLatency(clicks, onsets).ok).toBe(false);
  });
});
