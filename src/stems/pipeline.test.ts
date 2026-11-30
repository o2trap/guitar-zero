import { describe, expect, it } from 'vitest';
import {
  ALL_STEMS_OUTPUTS,
  BACKING_OUTPUTS,
  chunkWeights,
  overlapFor,
  planChunks,
  runSeparation,
  toModelInput,
  trackScale,
  type SegmentRunner,
} from './pipeline';
import { SEGMENT_SAMPLES, STEM_NAMES } from './types';

const SEG = 1000;
const OV = overlapFor(SEG); // 250

function noise(n: number, seed: number, amp = 0.3): Float32Array {
  let a = seed >>> 0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    a = (a * 1664525 + 1013904223) >>> 0;
    out[i] = amp * ((a / 4294967296) * 2 - 1);
  }
  return out;
}

/** Fake model: stem s = mix * gains[s] (identity when the gains sum to 1). */
function scalingModel(gains: number[], segment = SEG, calls?: Float32Array[]): SegmentRunner {
  return async (mix) => {
    calls?.push(mix.slice());
    const out = new Float32Array(gains.length * 2 * segment);
    gains.forEach((g, s) => {
      for (let k = 0; k < segment; k++) {
        out[(2 * s) * segment + k] = mix[k] * g;
        out[(2 * s + 1) * segment + k] = mix[segment + k] * g;
      }
    });
    return out;
  };
}

const SIX = [0.1, 0.2, 0.15, 0.25, 0.2, 0.1];

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

describe('planChunks', () => {
  it('covers every sample, chunks overlap by exactly `overlap`, all but the last are full', () => {
    for (const total of [1, 10, OV, OV + 1, SEG - 1, SEG, SEG + 1, 1749, 1750, 1751, 5000, 12345]) {
      const chunks = planChunks(total, SEG, OV);
      expect(chunks[0].start).toBe(0);
      expect(chunks[chunks.length - 1].end).toBe(total);
      for (let i = 0; i < chunks.length; i++) {
        if (i < chunks.length - 1) {
          expect(chunks[i].end - chunks[i].start).toBe(SEG);
          expect(chunks[i].end - chunks[i + 1].start).toBe(OV);
        }
        // The last chunk always has real audio beyond the overlap (no wasted chunk).
        if (i > 0) expect(chunks[i].end - chunks[i].start).toBeGreaterThan(OV);
      }
    }
  });

  it('uses one chunk for a segment or less and none for silence', () => {
    expect(planChunks(SEG, SEG, OV)).toEqual([{ start: 0, end: SEG }]);
    expect(planChunks(3, SEG, OV)).toEqual([{ start: 0, end: 3 }]);
    expect(planChunks(0, SEG, OV)).toEqual([]);
  });

  it('matches the real model geometry: 7.8 s segments, 5.85 s stride', () => {
    const minute = planChunks(60 * 44100);
    expect(minute.length).toBe(10); // ceil((60 - 1.95) / 5.85)
    expect(minute[1].start).toBe(SEGMENT_SAMPLES - Math.floor(SEGMENT_SAMPLES / 4));
  });

  it('rejects nonsense geometry', () => {
    expect(() => planChunks(10, 0, 0)).toThrow();
    expect(() => planChunks(10, 100, 100)).toThrow();
  });
});

describe('chunkWeights', () => {
  it('sum to exactly 1 at every sample (cross-fades are complementary, no edge fades)', () => {
    for (const total of [SEG, 1751, 5000, 4321]) {
      const chunks = planChunks(total, SEG, OV);
      const sum = new Float64Array(total);
      chunks.forEach((c, i) => {
        const w = chunkWeights(c, i, chunks.length, SEG, OV);
        expect(w.length).toBe(c.end - c.start);
        for (let k = 0; k < w.length; k++) sum[c.start + k] += w[k];
      });
      for (let i = 0; i < total; i++) expect(Math.abs(sum[i] - 1)).toBeLessThan(1e-6);
    }
  });

  it('ramps linearly over the overlap', () => {
    const chunks = planChunks(5000, SEG, OV);
    const w = chunkWeights(chunks[1], 1, chunks.length, SEG, OV);
    expect(w[0]).toBeCloseTo(0.5 / OV, 6);
    expect(w[OV - 1]).toBeCloseTo(1 - 0.5 / OV, 6);
    expect(w[OV]).toBe(1);
    expect(w[SEG - 1]).toBeCloseTo(0.5 / OV, 6);
  });
});

describe('runSeparation', () => {
  it('reconstructs the input through an identity model (overlap-add is transparent)', async () => {
    for (const total of [SEG, 1751, 6789]) {
      const left = noise(total, 1);
      const right = noise(total, 2);
      const out = await runSeparation(left, right, scalingModel(SIX), ALL_STEMS_OUTPUTS, { segment: SEG });
      const sumL = new Float32Array(total);
      const sumR = new Float32Array(total);
      for (const s of STEM_NAMES) {
        for (let i = 0; i < total; i++) {
          sumL[i] += out[s].left[i];
          sumR[i] += out[s].right[i];
        }
      }
      expect(maxAbsDiff(sumL, left)).toBeLessThan(1e-5);
      expect(maxAbsDiff(sumR, right)).toBeLessThan(1e-5);
      // Each stem is its gain times the input, including across chunk boundaries.
      const g = out.vocals.left.map((v, i) => v - 0.25 * left[i]);
      expect(Math.max(...g.map(Math.abs))).toBeLessThan(1e-5);
    }
  });

  it('builds backing (all but guitar) and guitar directly', async () => {
    const total = 4000;
    const left = noise(total, 3);
    const right = noise(total, 4);
    const out = await runSeparation(left, right, scalingModel(SIX), BACKING_OUTPUTS, { segment: SEG });
    expect(Object.keys(out).sort()).toEqual(['backing', 'guitar']);
    for (let i = 0; i < total; i += 37) {
      expect(out.backing.left[i]).toBeCloseTo(0.8 * left[i], 5);
      expect(out.backing.right[i]).toBeCloseTo(0.8 * right[i], 5);
      expect(out.guitar.right[i]).toBeCloseTo(0.2 * right[i], 5);
    }
  });

  it('feeds the model zero-padded, scale-normalised segments in order', async () => {
    const total = 1800;
    const left = noise(total, 5, 0.05);
    const right = noise(total, 6, 0.05);
    const calls: Float32Array[] = [];
    await runSeparation(left, right, scalingModel(SIX, SEG, calls), BACKING_OUTPUTS, { segment: SEG });
    expect(calls.length).toBe(planChunks(total, SEG, OV).length);
    const scale = trackScale(left, right);
    expect(calls[0][10]).toBeCloseTo(left[10] / scale, 5);
    expect(calls[0][SEG + 10]).toBeCloseTo(right[10] / scale, 5);
    expect(calls[1][0]).toBeCloseTo(left[SEG - OV] / scale, 5);
    // Last chunk: real audio then zeros.
    const lastStart = (calls.length - 1) * (SEG - OV);
    const realLen = total - lastStart;
    expect(calls[calls.length - 1][realLen - 1]).toBeCloseTo(left[total - 1] / scale, 5);
    expect(calls[calls.length - 1][realLen]).toBe(0);
    expect(calls[calls.length - 1][SEG + realLen]).toBe(0);
  });

  it('works with the real 343980-sample segment', async () => {
    const total = Math.round(SEGMENT_SAMPLES * 1.9);
    const left = noise(total, 7);
    const right = noise(total, 8);
    const out = await runSeparation(left, right, scalingModel(SIX, SEGMENT_SAMPLES), BACKING_OUTPUTS);
    let err = 0;
    for (let i = 0; i < total; i++) err = Math.max(err, Math.abs(out.backing.left[i] + out.guitar.left[i] - left[i]));
    expect(err).toBeLessThan(1e-5);
  });

  it('reports progress with an ETA', async () => {
    let t = 0;
    const seen: Array<{ done: number; total: number; etaSec: number }> = [];
    const runner = scalingModel(SIX);
    await runSeparation(noise(3000, 9), noise(3000, 10), async (m) => {
      t += 2000; // 2 s per segment
      return runner(m);
    }, BACKING_OUTPUTS, { segment: SEG, onProgress: (p) => seen.push(p), now: () => t });
    const total = planChunks(3000, SEG, OV).length;
    expect(seen[0]).toEqual({ done: 0, total, etaSec: 0 });
    expect(seen[seen.length - 1]).toEqual({ done: total, total, etaSec: 0 });
    expect(seen[1].etaSec).toBeCloseTo(2 * (total - 1), 6);
  });

  it('stops between segments when aborted', async () => {
    const ctrl = new AbortController();
    let calls = 0;
    const runner = scalingModel(SIX);
    const p = runSeparation(noise(9000, 1), noise(9000, 2), async (m) => {
      if (++calls === 2) ctrl.abort();
      return runner(m);
    }, BACKING_OUTPUTS, { segment: SEG, signal: ctrl.signal });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(2);
  });

  it('rejects a model output of the wrong size', async () => {
    const bad: SegmentRunner = async () => new Float32Array(4 * 2 * SEG);
    await expect(runSeparation(noise(500, 1), noise(500, 2), bad, BACKING_OUTPUTS, { segment: SEG })).rejects.toThrow(/expected 6x2x1000/);
  });

  it('handles silence and empty input', async () => {
    const z = new Float32Array(1500);
    const out = await runSeparation(z, z, scalingModel(SIX), BACKING_OUTPUTS, { segment: SEG });
    expect(out.backing.left.every((v) => v === 0)).toBe(true);
    const empty = await runSeparation(new Float32Array(0), new Float32Array(0), scalingModel(SIX), BACKING_OUTPUTS, { segment: SEG });
    expect(empty.backing.left.length).toBe(0);
  });
});

describe('toModelInput', () => {
  it('passes 44.1 kHz through and resamples other rates', () => {
    const l = noise(48000, 1);
    const same = toModelInput({ left: l, right: l, sampleRate: 44100 });
    expect(same.left).toBe(l);
    const r = toModelInput({ left: l, right: noise(48000, 2), sampleRate: 48000 });
    expect(r.left.length).toBe(44100);
    expect(r.right.length).toBe(44100);
  });
});
