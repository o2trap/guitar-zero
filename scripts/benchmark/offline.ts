/**
 * Offline re-decoding of a benchmark feature dump (features.ts format) for tuning the chord model
 * without re-running the audio front end. Pure (no Node APIs); driven by tune-offline.mjs.
 *
 * Each song's dumped treble/bass chroma is de-quantised (frame max x 0..255 shape), salience and the
 * key profile are recomputed from it exactly as the analyser does, and the frames are decoded by the
 * analyser's own `decodeFrameChords` (src/analysis/frameDecoder.ts). The initial key comes from the
 * caller (the analyser's `keyFromChroma`, which needs essentia). Chroma quantisation (8 bit per bin
 * relative to the frame max) is the only difference from the CI run.
 */
import type { DecodeInput, Key } from '../../src/analysis/chordModel';
import { chromaProfile, tonalSalience } from '../../src/analysis/frameDecoder';
import { eventsToSegments, wcsr, type LabeledSegment, type Wcsr } from '../../src/analysis/evalMetrics';
import type { CompactSong } from './features';

export interface OfflineSong {
  id: string;
  meta: Record<string, string | number>;
  duration: number;
  bounds: number[];
  input: DecodeInput;
  profile: Float64Array;
  /** Key the CI run ended up with (after the chord-based re-estimate). */
  dumpedKey: Key | null;
  dumpedLabels: string[];
  dumpedWcsr?: { root: number; majmin: number; sevenths: number };
  refs: Record<string, LabeledSegment[]>;
}

const dequant = (q: readonly number[], max: readonly number[], n: number): Float32Array => {
  const out = new Float32Array(n * 12);
  for (let f = 0; f < n; f++) for (let k = 0; k < 12; k++) out[f * 12 + k] = (q[f * 12 + k] / 255) * max[f];
  return out;
};

export function loadSong(song: CompactSong, vocab: readonly string[]): OfflineSong {
  const n = song.bounds.length - 1;
  const treble = dequant(song.treble, song.tMax, n);
  const bass = dequant(song.bass, song.bMax, n);
  const silent = Uint8Array.from(song.silent);
  const durations = new Float32Array(n);
  for (let j = 0; j < n; j++) durations[j] = song.bounds[j + 1] - song.bounds[j];
  const salience = tonalSalience(treble, bass, silent);
  const v = song.vocab ?? vocab;
  return {
    id: song.id,
    meta: song.meta ?? {},
    duration: song.duration,
    bounds: song.bounds,
    input: { treble, bass, silent, durations, salience },
    profile: chromaProfile(treble, bass, silent, durations),
    dumpedKey: song.key,
    dumpedLabels: song.decoded.map((i) => (i >= 0 ? v[i] : '?')),
    dumpedWcsr: song.wcsr,
    refs: Object.fromEntries(Object.entries(song.refs).map(([k, segs]) => [k, segs.map(([start, end, label]) => ({ start, end, label }))])),
  };
}

export interface SongScore {
  id: string;
  player: string;
  style: string;
  w: Wcsr;
  nEst: number;
  nRef: number;
}

export function scoreSong(
  song: OfflineSong,
  chords: ReadonlyArray<{ time: number; duration: number; chord: string }>,
  reference = 'performed',
): SongScore {
  const ref = song.refs[reference];
  const est = eventsToSegments(chords);
  return {
    id: song.id,
    player: String(song.meta.player ?? ''),
    style: String(song.meta.style ?? ''),
    w: wcsr(ref, est),
    nEst: est.filter((s) => s.label !== 'N').length,
    nRef: ref.filter((s) => s.label !== 'N').length,
  };
}

export interface Summary {
  songs: number;
  /** Duration-weighted (MIREX) WCSR. */
  root: number;
  majmin: number;
  sevenths: number;
  /** Mean per-song majmin. */
  meanMajmin: number;
  /** Share of songs with per-song majmin >= 0.8 / 0.7 / 0.5. */
  ge80: number;
  ge70: number;
  ge50: number;
  /** Estimated / reference chord segments (non-N), summed. */
  segRatio: number;
  /** Mean per-song majmin by style. */
  byStyle: Record<string, number>;
}

export function summarize(scores: readonly SongScore[]): Summary {
  const ev = scores.filter((s) => s.w.totals.majmin > 0);
  const weighted = (k: 'root' | 'majmin' | 'sevenths') => {
    let hit = 0;
    let tot = 0;
    for (const s of scores) {
      hit += s.w[k] * s.w.totals[k];
      tot += s.w.totals[k];
    }
    return tot > 0 ? hit / tot : 0;
  };
  const share = (t: number) => (ev.length ? ev.filter((s) => s.w.majmin >= t - 1e-9).length / ev.length : 0);
  const byStyle: Record<string, number> = {};
  for (const style of [...new Set(ev.map((s) => s.style))].sort()) {
    const xs = ev.filter((s) => s.style === style);
    byStyle[style] = xs.reduce((a, s) => a + s.w.majmin, 0) / xs.length;
  }
  return {
    songs: scores.length,
    root: weighted('root'),
    majmin: weighted('majmin'),
    sevenths: weighted('sevenths'),
    meanMajmin: ev.length ? ev.reduce((a, s) => a + s.w.majmin, 0) / ev.length : 0,
    ge80: share(0.8),
    ge70: share(0.7),
    ge50: share(0.5),
    segRatio: scores.reduce((a, s) => a + s.nEst, 0) / Math.max(1, scores.reduce((a, s) => a + s.nRef, 0)),
    byStyle,
  };
}

/** Players used for tuning; the rest are held out. */
export const TRAIN_PLAYERS: readonly string[] = ['00', '01', '02'];

export function splitOf(player: string): 'train' | 'test' {
  return TRAIN_PLAYERS.includes(player) ? 'train' : 'test';
}

/**
 * Objective for parameter search (TRAIN only): duration-weighted majmin plus the mean of the three
 * "% songs >= x" shares, so a change must help whole songs, not just total time.
 */
export function objective(s: Summary): number {
  return s.majmin + (s.ge80 + s.ge70 + s.ge50) / 3;
}

/** Per-player duration-weighted majmin (players sorted). */
export function majminByPlayer(scores: readonly SongScore[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of [...new Set(scores.map((s) => s.player))].sort()) out[p] = summarize(scores.filter((s) => s.player === p)).majmin;
  return out;
}

/**
 * Search acceptance on TRAIN: the candidate must raise the objective AND not lower any single
 * training player's majmin by more than `maxPlayerDrop` (so a change that only fits one player's
 * style, e.g. one who plays mostly power chords, is not taken).
 */
export function acceptStep(
  cand: { objective: number; byPlayer: Record<string, number> },
  cur: { objective: number; byPlayer: Record<string, number> },
  maxPlayerDrop = 0.01,
  minGain = 1e-4,
): boolean {
  if (!(cand.objective > cur.objective + minGain)) return false;
  return Object.keys(cur.byPlayer).every((p) => (cand.byPlayer[p] ?? 0) >= cur.byPlayer[p] - maxPlayerDrop);
}
