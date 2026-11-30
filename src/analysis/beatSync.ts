/**
 * Beat-synchronous aggregation: turn frame-level chroma into one chroma vector per beat (or beat
 * subdivision), the unit the chord HMM decodes. Median over the frames of a segment discards
 * transients (drum hits, picking noise, a short melody note) that only touch a few frames.
 * Pure functions.
 */

/**
 * Segment boundaries covering [0, duration]: every tracked beat (each beat split into
 * `subdivisions` equal parts), gaps longer than 1.5 beats filled at the beat period, and the
 * stretches before the first / after the last beat cut at the beat period too.
 * Returns strictly increasing times starting at 0 and ending at `duration`.
 */
export function beatGrid(beats: readonly number[], duration: number, subdivisions = 1): number[] {
  const sorted = beats.filter((t) => Number.isFinite(t) && t > 0 && t < duration).sort((a, b) => a - b);
  if (sorted.length < 2) return fixedGrid(duration, 0.5);
  const ibis: number[] = [];
  for (let i = 1; i < sorted.length; i++) ibis.push(sorted[i] - sorted[i - 1]);
  ibis.sort((a, b) => a - b);
  const ibi = ibis[ibis.length >> 1];
  const pts: number[] = [];
  // Before the first beat, step back at the beat period.
  const head: number[] = [];
  for (let t = sorted[0] - ibi; t > 0.05 * ibi; t -= ibi) head.unshift(t);
  pts.push(...head);
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0) {
      const gap = sorted[i] - sorted[i - 1];
      if (gap > 1.5 * ibi) {
        const k = Math.round(gap / ibi);
        for (let j = 1; j < k; j++) pts.push(sorted[i - 1] + (gap * j) / k);
      }
    }
    pts.push(sorted[i]);
  }
  for (let t = sorted[sorted.length - 1] + ibi; t < duration - 0.05 * ibi; t += ibi) pts.push(t);
  const out: number[] = [0];
  const all = [...pts, duration];
  let prev = 0;
  for (const t of all) {
    const step = (t - prev) / subdivisions;
    for (let j = 1; j <= subdivisions; j++) {
      const v = j === subdivisions ? t : prev + step * j;
      if (v - out[out.length - 1] > 1e-3) out.push(v);
    }
    prev = t;
  }
  if (out[out.length - 1] < duration) out.push(duration);
  else out[out.length - 1] = duration;
  return out;
}

/** Fixed-step boundaries [0, step, 2 step, ..., duration]. */
export function fixedGrid(duration: number, step: number): number[] {
  const out: number[] = [0];
  for (let t = step; t < duration - 1e-3; t += step) out.push(t);
  if (duration > 0) out.push(duration);
  return out;
}

export interface Aggregated {
  /** n x 12 */
  treble: Float32Array;
  /** n x 12 */
  bass: Float32Array;
  /** Mean frame RMS per segment. */
  rms: Float32Array;
}

/**
 * Aggregate per-frame chroma over segments [bounds[j], bounds[j+1]). Frame i is centred at
 * i * frameSeconds. `method` = median (default) or mean. A segment with no frame centre inside it
 * uses the nearest frame.
 */
export function aggregate(
  bounds: readonly number[],
  frameSeconds: number,
  treble: Float32Array,
  bass: Float32Array,
  rms: Float32Array,
  method: 'median' | 'mean' = 'median',
): Aggregated {
  const n = Math.max(0, bounds.length - 1);
  const nFrames = rms.length;
  const outT = new Float32Array(n * 12);
  const outB = new Float32Array(n * 12);
  const outR = new Float32Array(n);
  const col = new Float32Array(Math.max(16, Math.ceil(((bounds[n] ?? 0) - (bounds[0] ?? 0)) / frameSeconds) + 2));
  for (let j = 0; j < n; j++) {
    let a = Math.ceil(bounds[j] / frameSeconds - 1e-9);
    let b = Math.ceil(bounds[j + 1] / frameSeconds - 1e-9) - 1;
    a = Math.max(0, Math.min(nFrames - 1, a));
    b = Math.max(0, Math.min(nFrames - 1, b));
    if (b < a) {
      const mid = Math.round((bounds[j] + bounds[j + 1]) / 2 / frameSeconds);
      a = b = Math.max(0, Math.min(nFrames - 1, mid));
    }
    const len = b - a + 1;
    let r = 0;
    for (let i = a; i <= b; i++) r += rms[i];
    outR[j] = r / len;
    for (const [src, dst] of [
      [treble, outT],
      [bass, outB],
    ] as const) {
      for (let k = 0; k < 12; k++) {
        if (method === 'mean') {
          let s = 0;
          for (let i = a; i <= b; i++) s += src[i * 12 + k];
          dst[j * 12 + k] = s / len;
        } else {
          for (let i = a; i <= b; i++) col[i - a] = src[i * 12 + k];
          dst[j * 12 + k] = median(col, len);
        }
      }
    }
  }
  return { treble: outT, bass: outB, rms: outR };
}

function median(a: Float32Array, n: number): number {
  const s = Array.from(a.subarray(0, n)).sort((x, y) => x - y);
  return n % 2 ? s[n >> 1] : 0.5 * (s[(n >> 1) - 1] + s[n >> 1]);
}
