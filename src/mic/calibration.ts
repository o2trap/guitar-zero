/**
 * Latency calibration. Pure.
 *
 * The tutorial plays clicks scheduled at known AudioContext times and the player strums along;
 * the mic reports onset times on the same clock. Each onset − click difference is
 *   output latency + input latency + the player's own (roughly constant) anticipation/lag,
 * i.e. exactly the amount to subtract from `Strum.ctxTime` before comparing it with song time.
 *
 * Robust estimate:
 *  1. Collect every onset − click difference inside [minOffsetMs, maxOffsetMs].
 *  2. Find the densest offset (Gaussian kernel density, 10 ms bandwidth, 1 ms grid) — immune to
 *     the "nearest click" ambiguity when latency approaches half the click period.
 *  3. Match each click to the onset closest to click + mode (each onset used once), keep those
 *     within `matchWindowMs` of the mode.
 *  4. Reject outliers > max(3·MAD·1.4826, 15 ms) from the median; the offset is the MEAN of the
 *     remaining inliers (≈ 20 % tighter than their median for Gaussian timing jitter, and the
 *     outliers are already gone).
 *  ok = enough matches (≥ minMatches and ≥ minMatchFraction of the clicks), jitter ≤ maxJitterMs
 *  and the standard error of the offset (jitter / √matched) ≤ maxStdErrMs.
 */

export interface LatencyEstimate {
  /** Onset − click, ms (positive = strums arrive late; subtract from mic times). */
  offsetMs: number;
  /** Robust spread of the inliers (1.4826 · MAD), ms. */
  jitterMs: number;
  /** Clicks matched to an onset and kept as inliers. */
  matched: number;
  ok: boolean;
}

export interface CalibrationOptions {
  minOffsetMs: number;
  maxOffsetMs: number;
  matchWindowMs: number;
  minMatches: number;
  minMatchFraction: number;
  maxJitterMs: number;
  maxStdErrMs: number;
}

export const DEFAULT_CALIBRATION_OPTIONS: Readonly<CalibrationOptions> = Object.freeze({
  minOffsetMs: -150,
  maxOffsetMs: 500,
  matchWindowMs: 80,
  minMatches: 6,
  minMatchFraction: 0.5,
  maxJitterMs: 30,
  maxStdErrMs: 6,
});

function median(v: number[]): number {
  if (v.length === 0) return NaN;
  const s = v.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

/** Times in seconds (same clock for both). */
export function estimateLatency(
  clickTimes: number[],
  onsetTimes: number[],
  options: Partial<CalibrationOptions> = {},
): LatencyEstimate {
  const o = { ...DEFAULT_CALIBRATION_OPTIONS, ...options };
  const fail: LatencyEstimate = { offsetMs: 0, jitterMs: 0, matched: 0, ok: false };
  const clicks = clickTimes.filter(Number.isFinite).slice().sort((a, b) => a - b);
  const onsets = onsetTimes.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (clicks.length === 0 || onsets.length === 0) return fail;

  // 1. Candidate differences.
  const diffs: number[] = [];
  for (const c of clicks) {
    for (const t of onsets) {
      const d = (t - c) * 1000;
      if (d >= o.minOffsetMs && d <= o.maxOffsetMs) diffs.push(d);
    }
  }
  if (diffs.length === 0) return fail;

  // 2. Mode by kernel density.
  const bw = 10;
  let mode = diffs[0];
  let bestDensity = -1;
  for (let x = Math.floor(o.minOffsetMs); x <= Math.ceil(o.maxOffsetMs); x++) {
    let dens = 0;
    for (const d of diffs) {
      const z = (d - x) / bw;
      if (z > -4 && z < 4) dens += Math.exp(-0.5 * z * z);
    }
    if (dens > bestDensity) {
      bestDensity = dens;
      mode = x;
    }
  }

  // 3. One onset per click, closest to click + mode.
  const used = new Set<number>();
  const kept: number[] = [];
  for (const c of clicks) {
    let bi = -1;
    let be = Infinity;
    for (let i = 0; i < onsets.length; i++) {
      if (used.has(i)) continue;
      const e = Math.abs((onsets[i] - c) * 1000 - mode);
      if (e < be) {
        be = e;
        bi = i;
      }
    }
    if (bi >= 0 && be <= o.matchWindowMs) {
      used.add(bi);
      kept.push((onsets[bi] - c) * 1000);
    }
  }
  if (kept.length === 0) return fail;

  // 4. Outlier rejection around the median.
  const med = median(kept);
  const mad = median(kept.map((d) => Math.abs(d - med))) * 1.4826;
  const lim = Math.max(3 * mad, 15);
  const inliers = kept.filter((d) => Math.abs(d - med) <= lim);
  const offsetMs = inliers.reduce((a, b) => a + b, 0) / inliers.length;
  const jitterMs = median(inliers.map((d) => Math.abs(d - med))) * 1.4826;
  const matched = inliers.length;
  const ok =
    matched >= o.minMatches &&
    matched >= o.minMatchFraction * clicks.length &&
    jitterMs <= o.maxJitterMs &&
    jitterMs / Math.sqrt(matched) <= o.maxStdErrMs;
  return { offsetMs, jitterMs, matched, ok };
}
