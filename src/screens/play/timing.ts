/** Pure timing helpers for the play screen (all times in song seconds). */
import type { ChordEvent, Judgement } from '../../types';

/** Index of the last element of sorted `xs` that is <= t, or -1. */
export function lastIndexAtOrBefore(xs: ArrayLike<number>, t: number): number {
  let lo = 0;
  let hi = xs.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/**
 * 0..1 position within the current beat. Before the first / after the last
 * beat, extrapolates with the nearest beat interval (or `fallbackPeriod`).
 */
export function beatPhaseAt(beats: number[], t: number, fallbackPeriod = 0.5): number {
  if (beats.length === 0) return frac(t / fallbackPeriod);
  if (beats.length === 1) return frac((t - beats[0]) / fallbackPeriod);
  const i = lastIndexAtOrBefore(beats, t);
  if (i < 0) return frac((t - beats[0]) / (beats[1] - beats[0]));
  if (i >= beats.length - 1) {
    const p = beats[i] - beats[i - 1];
    return frac((t - beats[i]) / p);
  }
  const span = beats[i + 1] - beats[i];
  return span > 0 ? (t - beats[i]) / span : 0;
}

function frac(x: number): number {
  return x - Math.floor(x);
}

export interface ChordWindow {
  current: ChordEvent | null;
  next: ChordEvent | null;
  /** Song seconds until `next` starts (Infinity if none). */
  nextIn: number;
}

/** Chord sounding at `t` and the one after it. `events` sorted by time. */
export function chordWindowAt(events: ChordEvent[], times: number[], t: number): ChordWindow {
  const i = lastIndexAtOrBefore(times, t);
  const cur = i >= 0 ? events[i] : null;
  const current = cur && t < cur.time + Math.max(cur.duration, 0.01) ? cur : null;
  const next = events[i + 1] ?? null;
  return { current, next, nextIn: next ? next.time - t : Infinity };
}

/**
 * Apply the latency setting to an input's song time. `latencyOffsetMs` > 0
 * means inputs arrive late (audio/display/Bluetooth lag), so we move them
 * earlier. Real milliseconds are scaled to song time by the playback rate.
 */
export function applyLatency(songTime: number, latencyOffsetMs: number, rate = 1): number {
  return songTime - (latencyOffsetMs / 1000) * rate;
}

/** Song time at which a DOM input event happened (event.timeStamp vs performance.now()). */
export function inputSongTime(nowSong: number, nowMs: number, eventMs: number | undefined, rate: number): number {
  if (eventMs === undefined) return nowSong;
  const ago = nowMs - eventMs;
  if (!(ago >= 0 && ago < 250)) return nowSong;
  return nowSong - (ago / 1000) * rate;
}

/** Combo milestones that earn a fanfare / screen shake. */
export function isComboMilestone(combo: number): boolean {
  return combo === 10 || combo === 25 || (combo >= 50 && combo % 50 === 0);
}

/** Countdown digit for a pre-roll: 3,2,1 while `realLeft` > 0, then 0 (GO) for `goFor` s, then null. */
export function countdownDigit(realLeft: number, goFor = 0.6): 3 | 2 | 1 | 0 | null {
  if (realLeft > 0) return Math.min(3, Math.ceil(realLeft)) as 3 | 2 | 1;
  if (realLeft > -goFor) return 0;
  return null;
}

export interface LoopRegion {
  a: number | null;
  b: number | null;
  on: boolean;
}

/** Where to jump back to, if the loop should wrap at song time t. */
export function loopJumpTarget(loop: LoopRegion, t: number, leadIn = 1): number | null {
  if (!loop.on || loop.a === null || loop.b === null || loop.b <= loop.a) return null;
  return t >= loop.b ? Math.max(0, loop.a - leadIn) : null;
}

export const MIN_LOOP = 0.5;

export function stepSpeed(speed: number, delta: -1 | 1): number {
  const v = Math.round((speed + delta * 0.05) * 100) / 100;
  return Math.min(1, Math.max(0.5, v));
}

/** Outcome of a chord-change strum (`StrumNote.isChange`). */
export type ChangeResult = 'clean' | 'wrong' | 'missed';

/** Stage 1 has no mic: `chordOk` is undefined and changes are judged on timing only. */
export function changeResult(isChange: boolean, j: Judgement, chordOk?: boolean): ChangeResult | undefined {
  if (!isChange) return undefined;
  if (j === 'miss') return 'missed';
  return chordOk === false ? 'wrong' : 'clean';
}
