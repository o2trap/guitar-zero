/**
 * Pure helpers that turn per-frame chord labels into clean, song-time `ChordEvent[]`s and
 * manipulate event lists (merging, blip absorption, beat snapping, normalisation).
 *
 * Event lists produced here are sorted, non-overlapping and have strictly positive durations.
 */
import type { ChordEvent, ChordLabel } from '../types';

export const NO_CHORD: ChordLabel = 'N';

/** Events shorter than this (seconds) are considered degenerate and removed. */
export const MIN_EVENT_SECONDS = 1e-3;

/** Two events closer than this (seconds) are treated as touching. */
const ADJACENT_EPS = 0.05;

export interface FramesToEventsOptions {
  /** Events shorter than this (seconds) are absorbed into neighbours. Default 0.35. */
  minDuration?: number;
  /** Song length in seconds; the last event is extended/clipped to it. */
  duration?: number;
  /** Beat times to snap chord boundaries to (omit to disable snapping). */
  beats?: number[];
  /** Max distance (seconds) a boundary may move when snapping. Default: see `defaultSnapTolerance`. */
  snapTolerance?: number;
  /** Optional hook run after blip absorption and before beat snapping (e.g. boundary refinement). */
  refine?: (events: ChordEvent[]) => ChordEvent[];
}

const end = (e: ChordEvent): number => e.time + e.duration;

/**
 * Convert per-frame labels to events. Frame `i` is centred at `i * hopSeconds`, so the boundary
 * between frames `i-1` and `i` sits at `(i - 0.5) * hopSeconds`.
 */
export function framesToEvents(
  labels: ArrayLike<ChordLabel>,
  strengths: ArrayLike<number> | null,
  hopSeconds: number,
  opts: FramesToEventsOptions = {},
): ChordEvent[] {
  const n = labels.length;
  if (n === 0) return [];
  const minDuration = opts.minDuration ?? 0.35;
  const songEnd = opts.duration ?? (n - 0.5) * hopSeconds;
  const boundary = (i: number): number => (i <= 0 ? 0 : Math.min(songEnd, (i - 0.5) * hopSeconds));

  const runs: ChordEvent[] = [];
  let start = 0;
  let sum = 0;
  for (let i = 0; i <= n; i++) {
    if (i === n || (i > start && labels[i] !== labels[start])) {
      const t0 = boundary(start);
      const t1 = i === n ? songEnd : boundary(i);
      const ev: ChordEvent = { time: t0, duration: t1 - t0, chord: labels[start] };
      if (strengths) ev.strength = clamp01(sum / (i - start));
      if (ev.duration > MIN_EVENT_SECONDS) runs.push(ev);
      start = i;
      sum = 0;
    }
    if (i < n && strengths) sum += strengths[i];
  }

  let events = absorbShort(runs, minDuration);
  if (opts.refine) events = absorbShort(opts.refine(events), minDuration);
  if (opts.beats && opts.beats.length > 1) {
    const tol = opts.snapTolerance ?? defaultSnapTolerance(opts.beats);
    events = snapToBeats(events, opts.beats, tol);
    events = absorbShort(events, minDuration);
  }
  return normalizeEvents(events, opts.duration);
}

/** Sort, clip overlaps (earlier event is shortened), clip to `duration`, drop degenerate events. */
export function normalizeEvents(events: readonly ChordEvent[], duration?: number): ChordEvent[] {
  const sorted = events
    .filter((e) => Number.isFinite(e.time) && Number.isFinite(e.duration))
    .map((e) => ({ ...e }))
    .sort((a, b) => a.time - b.time);
  const out: ChordEvent[] = [];
  for (const e of sorted) {
    if (e.time < 0) {
      e.duration += e.time;
      e.time = 0;
    }
    if (duration !== undefined && end(e) > duration) e.duration = duration - e.time;
    const prev = out[out.length - 1];
    if (prev && end(prev) > e.time) {
      prev.duration = e.time - prev.time;
      if (prev.duration <= MIN_EVENT_SECONDS) out.pop();
    }
    if (e.duration > MIN_EVENT_SECONDS) out.push(e);
  }
  return out;
}

/** Merge consecutive touching events with the same label (strength = duration-weighted mean). */
export function mergeIdentical(events: readonly ChordEvent[]): ChordEvent[] {
  const out: ChordEvent[] = [];
  for (const src of events) {
    const e = { ...src };
    const prev = out[out.length - 1];
    if (prev && prev.chord === e.chord && e.time - end(prev) <= ADJACENT_EPS) {
      const total = end(e) - prev.time;
      prev.strength = mergeStrength(prev, e);
      prev.duration = total;
      if (prev.strength === undefined) delete prev.strength;
    } else {
      out.push(e);
    }
  }
  return out;
}

/**
 * Repeatedly take the shortest event shorter than `minDuration` and absorb it into a touching
 * neighbour. Neighbour choice: if both neighbours share a label they are fused across it;
 * otherwise a real chord prefers a non-"N" neighbour, then the longer neighbour (ties: earlier).
 * A short event with no touching neighbour is dropped. Output is merged and sorted.
 */
export function absorbShort(events: readonly ChordEvent[], minDuration: number): ChordEvent[] {
  const list = mergeIdentical(normalizeEvents(events));
  if (!(minDuration > 0)) return list;
  for (;;) {
    let idx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].duration < minDuration && (idx < 0 || list[i].duration < list[idx].duration)) idx = i;
    }
    if (idx < 0 || list.length <= 1) break;
    const e = list[idx];
    const prev = idx > 0 && e.time - end(list[idx - 1]) <= ADJACENT_EPS ? list[idx - 1] : null;
    const next =
      idx < list.length - 1 && list[idx + 1].time - end(e) <= ADJACENT_EPS ? list[idx + 1] : null;

    if (!prev && !next) {
      list.splice(idx, 1);
      continue;
    }
    if (prev && next && prev.chord === next.chord) {
      prev.strength = mergeStrength(prev, next);
      if (prev.strength === undefined) delete prev.strength;
      prev.duration = end(next) - prev.time;
      list.splice(idx, 2);
      continue;
    }
    const target = pickNeighbour(e, prev, next);
    if (prev && target === prev) {
      prev.duration = end(e) - prev.time;
    } else if (next) {
      next.duration = end(next) - e.time;
      next.time = e.time;
    }
    list.splice(idx, 1);
  }
  return list;
}

function pickNeighbour(e: ChordEvent, prev: ChordEvent | null, next: ChordEvent | null): ChordEvent | null {
  if (!prev) return next;
  if (!next) return prev;
  if (e.chord !== NO_CHORD) {
    const pN = prev.chord === NO_CHORD;
    const nN = next.chord === NO_CHORD;
    if (pN && !nN) return next;
    if (nN && !pN) return prev;
  }
  return next.duration > prev.duration ? next : prev;
}

/** Default snapping tolerance: 35% of the median beat interval, capped at 0.25 s. */
export function defaultSnapTolerance(beats: readonly number[]): number {
  const ibi = medianInterval(beats);
  return ibi > 0 ? Math.min(0.25, 0.35 * ibi) : 0;
}

/**
 * Move each boundary between touching events to the nearest beat if it lies within `tolerance`
 * seconds and neither event would shrink below 50 ms.
 */
export function snapToBeats(events: readonly ChordEvent[], beats: readonly number[], tolerance: number): ChordEvent[] {
  const list = events.map((e) => ({ ...e }));
  if (beats.length === 0 || !(tolerance > 0)) return list;
  const guard = 0.05;
  for (let i = 1; i < list.length; i++) {
    const prev = list[i - 1];
    const cur = list[i];
    if (cur.time - end(prev) > ADJACENT_EPS) continue;
    const b = nearest(beats, cur.time);
    if (Math.abs(b - cur.time) > tolerance) continue;
    const curEnd = end(cur);
    if (b - prev.time < guard || curEnd - b < guard) continue;
    prev.duration = b - prev.time;
    cur.time = b;
    cur.duration = curEnd - b;
  }
  return list;
}

/** Median of successive differences (0 if fewer than two values). */
export function medianInterval(times: readonly number[]): number {
  if (times.length < 2) return 0;
  const d: number[] = [];
  for (let i = 1; i < times.length; i++) d.push(times[i] - times[i - 1]);
  d.sort((a, b) => a - b);
  const m = d.length >> 1;
  return d.length % 2 ? d[m] : (d[m - 1] + d[m]) / 2;
}

/** Nearest value in a sorted array (binary search). */
function nearest(sorted: readonly number[], t: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= t) lo = mid;
    else hi = mid;
  }
  return Math.abs(sorted[lo] - t) <= Math.abs(sorted[hi] - t) ? sorted[lo] : sorted[hi];
}

function mergeStrength(a: ChordEvent, b: ChordEvent): number | undefined {
  if (a.strength === undefined && b.strength === undefined) return undefined;
  if (a.strength === undefined) return b.strength;
  if (b.strength === undefined) return a.strength;
  const total = a.duration + b.duration;
  return total > 0 ? (a.strength * a.duration + b.strength * b.duration) / total : a.strength;
}

function clamp01(x: number): number {
  return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;
}
