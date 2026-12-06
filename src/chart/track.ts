/**
 * Pure helpers for a chart's base chord track as the chord editor and sheet aligners see it:
 * a contiguous run of blocks covering [0, duration] (gaps filled with "N"), plus a beat grid
 * to snap to.
 */
import type { BeatInfo, ChordEvent, ChordLabel } from '../types';

export const NO_CHORD: ChordLabel = 'N';
/** Shortest block the editor allows (seconds). */
export const MIN_BLOCK = 0.05;
const EPS = 1e-6;

export const blockEnd = (e: ChordEvent): number => e.time + e.duration;

const round = (t: number): number => Math.round(t * 1e4) / 1e4;

/**
 * Sorted, contiguous blocks from 0 to `duration`: overlaps are clipped, gaps become "N", blocks
 * shorter than MIN_BLOCK are absorbed by their predecessor, touching "N" blocks are merged. An empty
 * input gives one "N" block.
 */
export function toTrack(chords: readonly ChordEvent[], duration: number): ChordEvent[] {
  const end = duration > 0 ? duration : Math.max(0, ...chords.map(blockEnd));
  if (end <= 0) return [];
  const sorted = chords.filter((c) => Number.isFinite(c.time) && Number.isFinite(c.duration) && c.duration > 0 && c.time < end).sort((a, b) => a.time - b.time);
  const out: ChordEvent[] = [];
  let t = 0;
  for (const c of sorted) {
    const start = Math.max(c.time, t);
    const stop = Math.min(blockEnd(c), end);
    if (stop - start < EPS) continue;
    if (start - t > EPS) out.push({ time: t, duration: start - t, chord: NO_CHORD });
    out.push({ time: start, duration: stop - start, chord: c.chord || NO_CHORD });
    t = stop;
  }
  if (end - t > EPS) out.push({ time: t, duration: end - t, chord: NO_CHORD });
  // Absorb slivers.
  const clean: ChordEvent[] = [];
  for (const b of out) {
    const prev = clean[clean.length - 1];
    if (prev && ((b.duration < MIN_BLOCK) || (prev.chord === NO_CHORD && b.chord === NO_CHORD))) prev.duration += b.duration;
    else if (prev && prev.duration < MIN_BLOCK) {
      clean[clean.length - 1] = { ...b, time: prev.time, duration: prev.duration + b.duration };
    } else clean.push({ time: b.time, duration: b.duration, chord: b.chord });
  }
  return clean.map((b) => ({ time: round(b.time), duration: round(b.duration), chord: b.chord }));
}

/** Merge neighbouring blocks with the same chord. */
export function mergeSame(track: readonly ChordEvent[]): ChordEvent[] {
  const out: ChordEvent[] = [];
  for (const b of track) {
    const prev = out[out.length - 1];
    if (prev && prev.chord === b.chord && Math.abs(blockEnd(prev) - b.time) < 1e-3) prev.duration = round(blockEnd(b) - prev.time);
    else out.push({ time: b.time, duration: b.duration, chord: b.chord });
  }
  return out;
}

export function sameChords(a: readonly ChordEvent[], b: readonly ChordEvent[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => x.chord === b[i].chord && Math.abs(x.time - b[i].time) < 1e-3 && Math.abs(x.duration - b[i].duration) < 1e-3);
}

/**
 * Beats to snap to, sorted, inside [0, duration]. Uses the tracked beats when there are at least
 * two; otherwise a steady grid from the bpm (120 if unknown) starting at the first beat (or 0).
 */
export function beatGrid(beat: BeatInfo, duration: number): number[] {
  const tracked = [...(beat.beats ?? [])].filter((b) => Number.isFinite(b) && b >= 0 && b <= duration).sort((a, b) => a - b);
  if (tracked.length >= 2) return tracked;
  const bpm = beat.bpm > 30 && beat.bpm < 300 ? beat.bpm : 120;
  const step = 60 / bpm;
  const first = tracked[0] ?? 0;
  const out: number[] = [];
  const start = first - Math.floor(first / step) * step;
  for (let t = start; t <= duration + EPS; t += step) out.push(round(t));
  return out;
}

/** Index of the beat nearest to `t` (-1 for an empty grid). */
export function nearestBeatIndex(t: number, beats: readonly number[]): number {
  if (beats.length === 0) return -1;
  let lo = 0;
  let hi = beats.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] <= t) lo = mid;
    else hi = mid;
  }
  return Math.abs(beats[lo] - t) <= Math.abs(beats[hi] - t) ? lo : hi;
}

/** `t` moved to the nearest beat (unchanged for an empty grid). */
export function snapToBeat(t: number, beats: readonly number[]): number {
  const i = nearestBeatIndex(t, beats);
  return i < 0 ? t : beats[i];
}

/** First beat strictly after `t` (dir 1) or strictly before it (dir -1), or null. */
export function adjacentBeat(t: number, beats: readonly number[], dir: -1 | 1): number | null {
  if (dir > 0) {
    for (const b of beats) if (b > t + 1e-3) return b;
    return null;
  }
  for (let i = beats.length - 1; i >= 0; i--) if (beats[i] < t - 1e-3) return beats[i];
  return null;
}

/** Index of the block containing `t` (the last block for t >= end). */
export function blockAt(track: readonly ChordEvent[], t: number): number {
  if (track.length === 0) return -1;
  for (let i = 0; i < track.length; i++) if (t < blockEnd(track[i])) return i;
  return track.length - 1;
}

/** Typical beat length (median gap) of a grid, or 0.5 s. */
export function beatLength(beats: readonly number[]): number {
  if (beats.length < 2) return 0.5;
  const gaps = beats.slice(1).map((b, i) => b - beats[i]).sort((a, b) => a - b);
  return gaps[gaps.length >> 1] || 0.5;
}
