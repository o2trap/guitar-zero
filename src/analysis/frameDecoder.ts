/**
 * Frame-level half of the hmm chord engine: from beat-synchronous chroma frames to chord events.
 * Pure (no WASM): essentiaAnalyzer.ts computes the chroma and the initial (chroma-only) key and
 * calls `decodeFrameChords`; the offline tuning harness (scripts/benchmark/tune-offline.mjs) calls
 * the same function on dumped features, so both decode identically.
 */
import type { ChordEvent } from '../types';
import { NO_CHORD, absorbShort, normalizeEvents } from './segments';
import { decodeChords, keyFromChords, type ChordModelOptions, type DecodeInput, type Key } from './chordModel';

/** Minimum chord event length in the chart (song seconds). */
export const MIN_CHORD_SECONDS = 0.35;

/** Chroma energy per frame relative to the median over non-silent frames (see DecodeInput.salience). */
export function tonalSalience(treble: Float32Array, bass: Float32Array, silent: Uint8Array): Float32Array {
  const n = silent.length;
  const energy = new Float32Array(n);
  const voiced: number[] = [];
  for (let j = 0; j < n; j++) {
    let e = 0;
    for (let k = 0; k < 12; k++) e += treble[j * 12 + k] + bass[j * 12 + k];
    energy[j] = e;
    if (!silent[j]) voiced.push(e);
  }
  voiced.sort((a, b) => a - b);
  const med = voiced.length ? voiced[voiced.length >> 1] : 0;
  return energy.map((e) => (med > 0 ? e / med : 0));
}

/** Duration-weighted mean of the normalised treble chroma + half the normalised bass chroma (C = 0). */
export function chromaProfile(treble: Float32Array, bass: Float32Array, silent: Uint8Array, durations: Float32Array): Float64Array {
  const profile = new Float64Array(12);
  for (let j = 0; j < durations.length; j++) {
    if (silent[j]) continue;
    let tn = 0;
    let bn = 0;
    for (let k = 0; k < 12; k++) {
      tn += treble[j * 12 + k];
      bn += bass[j * 12 + k];
    }
    for (let k = 0; k < 12; k++) {
      profile[k] += durations[j] * ((tn > 0 ? treble[j * 12 + k] / tn : 0) + 0.5 * (bn > 0 ? bass[j * 12 + k] / bn : 0));
    }
  }
  return profile;
}

export interface FrameDecodeOptions {
  /**
   * 'chords' (default): decode once with `initialKey`, re-estimate the key from those chords and
   * decode again; 'fixed': use `initialKey` as is; 'none': no key prior.
   */
  keyMode?: 'chords' | 'fixed' | 'none';
  chordModel?: Partial<ChordModelOptions>;
  /** Song seconds per audio second (frame `durations` are already in song seconds). Default 1. */
  timeScale?: number;
}

export interface FrameDecodeResult {
  /** Viterbi label per frame (with the key prior), before short chords are absorbed. */
  labels: string[];
  confidence: Float32Array;
  key: Key | null;
  /** Chart events in the time base of `bounds`. */
  chords: ChordEvent[];
}

/**
 * Decode chords on frames [bounds[j], bounds[j+1]) (`input.durations` in song seconds), starting from
 * `initialKey` (null = no key prior), and turn them into chart events (runs merged, blips shorter
 * than MIN_CHORD_SECONDS song seconds absorbed).
 */
export function decodeFrameChords(
  input: DecodeInput,
  bounds: readonly number[],
  initialKey: Key | null,
  profile: ArrayLike<number> | undefined,
  duration: number,
  options: FrameDecodeOptions = {},
): FrameDecodeResult {
  const n = input.durations.length;
  const timeScale = options.timeScale ?? 1;
  const keyMode = options.keyMode ?? 'chords';
  let key = keyMode === 'none' ? null : initialKey;
  if (keyMode === 'chords') {
    // Two passes: decode with the chroma key, then re-estimate the key from the chords found
    // (far more robust between neighbouring keys) and decode again.
    const first = decodeChords(input, key, options.chordModel);
    key = keyFromChords(first.labels, input.durations, profile) ?? key;
  }
  const { labels, confidence } = decodeChords(input, key, options.chordModel);
  const events: ChordEvent[] = [];
  for (let j = 0; j < n; j++) {
    events.push({
      time: bounds[j],
      duration: bounds[j + 1] - bounds[j],
      chord: labels[j],
      strength: labels[j] === NO_CHORD ? 0 : confidence[j],
    });
  }
  const merged = absorbShort(events, MIN_CHORD_SECONDS / timeScale);
  for (const e of merged) e.strength = e.chord === NO_CHORD ? 0 : Math.min(1, Math.max(0.01, e.strength ?? 0));
  return { labels, confidence, key, chords: normalizeEvents(merged, duration) };
}
