/**
 * Aligning a parsed chord sheet to a song's timeline WITHOUT its audio (fallback).
 *
 * The real aligner listens to the recording: hmmAlign.ts (HMM over the analysis' per-beat chord
 * scores), driven by audioAlign.ts. `naiveAlign` is what's left when there is no audio to listen
 * to (YouTube songs, songs saved chart-only, browsers that can't run the analysis): it maps the
 * sheet's chord order onto the existing automatic chord boundaries. The editor then opens with the
 * result so the player can fix the timing by hand.
 */
import { beatGrid, toTrack, NO_CHORD, nearestBeatIndex } from '../chart/track';
import type { Chart, ChordEvent, ChordLabel } from '../types';
import type { ParsedSheet } from './parseSheet';

/** An aligner that only sees the chart (no audio). */
export interface SheetAligner {
  /** Timed chords for the whole song (contiguous, covering [0, chart.duration]). */
  align(sheet: ParsedSheet, chart: Chart): Promise<ChordEvent[]>;
}

/**
 * Fallback aligner (no audio).
 *
 * Works on the beat grid between the first and last automatically detected chord ("the music"):
 * the sheet's n chords get n consecutive beat ranges, in order, each at least one beat long.
 * Boundaries are placed near an even split of the beats but prefer beats where the automatic
 * analysis already changes chord (dynamic programming over the beat grid), which merges
 * automatic blocks when the sheet has fewer chords and splits them on beats when it has more.
 * Silence before/after the music stays "N". With fewer beats than chords, the music is split evenly.
 */
export function naiveAlignChords(sequence: readonly ChordLabel[], chart: Chart): ChordEvent[] {
  const duration = chart.duration > 0 ? chart.duration : Math.max(0, ...chart.chords.map((c) => c.time + c.duration));
  const n = sequence.length;
  if (n === 0 || duration <= 0) return toTrack(chart.chords, duration);

  const auto = toTrack(chart.chords, duration);
  const music = auto.filter((c) => c.chord !== NO_CHORD);
  let t0 = music.length ? music[0].time : 0;
  let t1 = music.length ? music[music.length - 1].time + music[music.length - 1].duration : duration;
  if (t1 - t0 < 0.5) {
    t0 = 0;
    t1 = duration;
  }

  const grid = beatGrid(chart.beat, duration);
  const i0 = nearestBeatIndex(t0, grid);
  const i1 = nearestBeatIndex(t1, grid);
  let beats = i0 >= 0 && i1 > i0 ? grid.slice(i0, i1 + 1) : [];
  if (beats.length > 0) {
    // Keep the music's real edges (don't drop the start/end of a chord between beats).
    beats = [Math.min(t0, beats[0]), ...beats.slice(1, -1), Math.max(t1, beats[beats.length - 1])];
    if (beats[0] < 0) beats[0] = 0;
    if (beats[beats.length - 1] > duration) beats[beats.length - 1] = duration;
  }
  const K = beats.length - 1; // beat intervals

  let times: number[];
  if (K < n) {
    times = Array.from({ length: n + 1 }, (_, k) => t0 + ((t1 - t0) * k) / n);
  } else {
    const isAuto = new Set<number>();
    for (const c of music.slice(1)) {
      const j = nearestBeatIndex(c.time, beats);
      if (j > 0 && j < K) isAuto.add(j);
    }
    const bounds = chooseBoundaries(n, K, isAuto);
    times = [beats[0], ...bounds.map((j) => beats[j]), beats[K]];
  }

  const out: ChordEvent[] = [];
  if (times[0] > 0) out.push({ time: 0, duration: times[0], chord: NO_CHORD });
  sequence.forEach((chord, k) => out.push({ time: times[k], duration: times[k + 1] - times[k], chord }));
  if (times[n] < duration) out.push({ time: times[n], duration: duration - times[n], chord: NO_CHORD });
  return toTrack(out, duration);
}

/**
 * Pick n-1 strictly increasing beat indices in [1, K-1] (so every chord gets >= 1 beat) near the
 * even split k*K/n, with a penalty for beats that aren't automatic chord changes.
 */
function chooseBoundaries(n: number, K: number, isAuto: Set<number>): number[] {
  const m = n - 1;
  if (m === 0) return [];
  const perChord = K / n;
  const penalty = Math.max(0.75, Math.min(4, perChord / 2));
  const cost = (k: number, j: number) => Math.abs(j - (k * K) / n) + (isAuto.has(j) ? 0 : penalty);
  // dp[k][j]: best cost with boundary k (1-based) at beat j.
  let prev = new Float64Array(K + 1).fill(Infinity);
  const from: Int32Array[] = [];
  for (let j = 1; j <= K - m; j++) prev[j] = cost(1, j);
  from.push(new Int32Array(K + 1).fill(-1));
  for (let k = 2; k <= m; k++) {
    const cur = new Float64Array(K + 1).fill(Infinity);
    const back = new Int32Array(K + 1).fill(-1);
    let bestPrev = Infinity;
    let bestJ = -1;
    for (let j = k; j <= K - (m - k) - 1; j++) {
      // best over prev[j'] for j' < j
      if (prev[j - 1] < bestPrev) {
        bestPrev = prev[j - 1];
        bestJ = j - 1;
      }
      if (bestJ >= 0) {
        cur[j] = bestPrev + cost(k, j);
        back[j] = bestJ;
      }
    }
    from.push(back);
    prev = cur;
  }
  let j = -1;
  let best = Infinity;
  for (let x = m; x <= K - 1; x++) {
    if (prev[x] < best) {
      best = prev[x];
      j = x;
    }
  }
  const out = new Array<number>(m);
  for (let k = m; k >= 1; k--) {
    out[k - 1] = j;
    j = from[k - 1][j];
  }
  return out;
}

/** Fallback aligner (no audio), see `naiveAlignChords`. The UI uses audioAlign.ts, which falls back to this. */
export const naiveAlign: SheetAligner = {
  align: (sheet, chart) => Promise.resolve(naiveAlignChords(sheet.sequence, chart)),
};
