/**
 * Build the three playable levels (chords + strum targets) from raw analysis output.
 *
 * Chord selection (each level derived from the one above, so beginner <= advanced <= pro changes):
 *   pro      = every detected change, cleaned (sorted, no overlaps, identical neighbours merged)
 *   advanced = pro with changes shorter than ~1 beat absorbed into neighbours
 *   beginner = advanced simplified to major/minor triads, rare chords absorbed, and at least
 *              min(2 bars, max(1 bar, 4 s)) between changes (2 bars at normal/fast tempo)
 * "N" (no chord) takes part in absorption (so short silences get filled) and is then dropped, so
 * levels have gaps (and no strums) where there is no harmony.
 *
 * Strums (all levels): one `isChange` strum on every chord change (on or off the grid), plus
 *   beginner: nothing else, except one strum per bar (downbeats) inside chords longer than 2 bars
 *   advanced: beats 1 and 3 of each bar (half notes)
 *   pro:      every beat, plus 8th-note midpoints when tempo < 100 bpm
 * Grid strums too close to a change (< half a subdivision) are dropped; strums are deduplicated
 * within 60 ms, sorted and kept inside [0, duration).
 *
 * Beat grid: tracked beats when confidence >= GRID_MIN_CONFIDENCE (extrapolated to cover the song,
 * gaps filled); otherwise a grid synthesised from bpm (if bpm is credible); otherwise a 120 bpm grid
 * anchored at each chord's start ("chord boundaries alone"). Bar phase (which beat is "1") is the
 * phase on which most chord changes land; 4/4 is assumed.
 */
import type { BeatInfo, ChordEvent, ChordLabel, Difficulty, LevelChart, StrumNote } from '../types';
import { NO_CHORD, absorbShort, medianInterval, mergeIdentical, normalizeEvents } from './segments';

/** Advanced drops changes shorter than this many beats (a bit under 1 to tolerate jitter). */
export const ADVANCED_MIN_BEATS = 0.9;
/** A chord is "main" for beginner if it covers at least this share of chorded time... */
export const BEGINNER_MAIN_SHARE = 0.05;
/** ...or is one of the this-many most used chords. */
export const BEGINNER_MIN_MAIN_CHORDS = 3;
/** Use tracked beats as the grid only at or above this (0..1) confidence. */
export const GRID_MIN_CONFIDENCE = 0.15;
/** Pro adds 8th notes below this tempo. */
export const PRO_EIGHTHS_BELOW_BPM = 100;
/** Strums closer than this are merged. */
export const STRUM_DEDUPE_SECONDS = 0.06;
const BEATS_PER_BAR = 4;
const FALLBACK_BEAT_SECONDS = 0.5;

/** Beginner minimum time between changes: 2 bars, but never more than max(1 bar, 4 s). */
export function beginnerMinSpacing(beatSeconds: number): number {
  const bar = BEATS_PER_BAR * beatSeconds;
  return Math.min(2 * bar, Math.max(bar, 4));
}

export function buildAllLevels(chords: ChordEvent[], beat: BeatInfo, duration: number): Record<Difficulty, LevelChart> {
  return {
    beginner: buildLevel(chords, beat, duration, 'beginner'),
    advanced: buildLevel(chords, beat, duration, 'advanced'),
    pro: buildLevel(chords, beat, duration, 'pro'),
  };
}

export function buildLevel(chords: ChordEvent[], beat: BeatInfo, duration: number, d: Difficulty): LevelChart {
  const songEnd = duration > 0 ? duration : Math.max(0, ...chords.map((c) => c.time + c.duration));
  const grid = makeGrid(beat, songEnd, chords);
  const events = selectChords(chords, grid.beatSeconds, songEnd, d);
  return { difficulty: d, chords: events, strums: makeStrums(events, grid, songEnd, d) };
}

/* ---------------------------------------- chords ---------------------------------------- */

function selectChords(chords: ChordEvent[], beatSeconds: number, duration: number, d: Difficulty): ChordEvent[] {
  const pro = mergeIdentical(normalizeEvents(chords, duration > 0 ? duration : undefined));
  if (d === 'pro') return finish(pro);
  const advanced = absorbShort(pro, ADVANCED_MIN_BEATS * beatSeconds);
  if (d === 'advanced') return finish(advanced);
  const simplified = mergeIdentical(advanced.map((e) => ({ ...e, chord: simplifyToTriad(e.chord) })));
  // Slightly under the nominal spacing so changes landing exactly on the grid survive jitter.
  return finish(absorbShort(absorbRare(simplified), beginnerMinSpacing(beatSeconds) * 0.95));
}

/** Drop "N", guarantee sorted, non-overlapping, positive-length output. */
function finish(events: ChordEvent[]): ChordEvent[] {
  return normalizeEvents(events.filter((e) => e.chord !== NO_CHORD));
}

/* ----------------------------------------- grid ----------------------------------------- */

interface Grid {
  beatSeconds: number;
  /** Beat positions within the bar (0 = downbeat) for the beats inside [from, to). */
  beatsIn(from: number, to: number, chordStart: number): Array<{ time: number; pos: number }>;
}

function makeGrid(beat: BeatInfo | undefined, duration: number, chords: ChordEvent[]): Grid {
  const tracked = (beat?.beats ?? [])
    .filter((t) => Number.isFinite(t) && t >= 0 && t < duration)
    .sort((a, b) => a - b);
  const confidence = beat?.confidence ?? 0;
  const bpm = beat?.bpm ?? 0;
  const firstChord = chords.find((c) => c.chord !== NO_CHORD && c.duration > 0)?.time ?? 0;

  let times: number[] | null = null;
  let ibi = FALLBACK_BEAT_SECONDS;
  if (confidence >= GRID_MIN_CONFIDENCE && tracked.length >= 4) {
    ibi = medianInterval(tracked);
    times = fillGrid(tracked, ibi, duration);
  } else if (confidence > 0 && bpm >= 30 && bpm <= 300) {
    ibi = 60 / bpm;
    times = fillGrid([tracked.length ? tracked[0] : firstChord], ibi, duration);
  }

  if (!times) {
    // No usable tempo: a 120 bpm grid anchored at each chord's own start.
    return {
      beatSeconds: ibi,
      beatsIn(from, to, chordStart) {
        const out: Array<{ time: number; pos: number }> = [];
        const k0 = Math.max(0, Math.ceil((from - chordStart) / ibi - 1e-9));
        for (let k = k0; chordStart + k * ibi < to; k++) out.push({ time: chordStart + k * ibi, pos: k % BEATS_PER_BAR });
        return out;
      },
    };
  }

  const grid = times;
  const phase = barPhase(grid, chords, ibi);
  return {
    beatSeconds: ibi,
    beatsIn(from, to) {
      const out: Array<{ time: number; pos: number }> = [];
      for (let i = lowerBound(grid, from); i < grid.length && grid[i] < to; i++) {
        out.push({ time: grid[i], pos: (((i - phase) % BEATS_PER_BAR) + BEATS_PER_BAR) % BEATS_PER_BAR });
      }
      return out;
    },
  };
}

/** Extend sorted beats to cover [0, duration) with spacing ~ibi and fill gaps > 1.5 ibi. */
function fillGrid(beats: number[], ibi: number, duration: number): number[] {
  if (!(ibi > 0)) return beats;
  const out: number[] = [];
  for (let t = beats[0] - ibi; t >= -1e-9; t -= ibi) out.unshift(Math.max(0, t));
  for (let i = 0; i < beats.length; i++) {
    if (i > 0) {
      const gap = beats[i] - beats[i - 1];
      if (gap > 1.5 * ibi) {
        const n = Math.round(gap / ibi);
        for (let k = 1; k < n; k++) out.push(beats[i - 1] + (gap * k) / n);
      }
    }
    out.push(beats[i]);
  }
  for (let t = beats[beats.length - 1] + ibi; t < duration; t += ibi) out.push(t);
  return out;
}

/** Which grid index modulo 4 is the downbeat: the one most chord changes land on. */
function barPhase(grid: number[], chords: ChordEvent[], ibi: number): number {
  const votes = [0, 0, 0, 0];
  for (const c of chords) {
    if (c.chord === NO_CHORD) continue;
    const i = nearestIndex(grid, c.time);
    if (i >= 0 && Math.abs(grid[i] - c.time) <= 0.3 * ibi) votes[i % BEATS_PER_BAR] += 1;
  }
  let best = 0;
  for (let p = 1; p < BEATS_PER_BAR; p++) if (votes[p] > votes[best]) best = p;
  return best;
}

function lowerBound(a: number[], t: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function nearestIndex(a: number[], t: number): number {
  if (a.length === 0) return -1;
  const i = lowerBound(a, t);
  if (i === 0) return 0;
  if (i >= a.length) return a.length - 1;
  return t - a[i - 1] <= a[i] - t ? i - 1 : i;
}

/* ---------------------------------------- strums ---------------------------------------- */

function makeStrums(events: ChordEvent[], grid: Grid, duration: number, d: Difficulty): StrumNote[] {
  const ibi = grid.beatSeconds;
  const eighths = d === 'pro' && 60 / ibi < PRO_EIGHTHS_BELOW_BPM;
  const subdivision = d === 'pro' ? (eighths ? ibi / 2 : ibi) : d === 'advanced' ? 2 * ibi : BEATS_PER_BAR * ibi;
  const gap = Math.max(STRUM_DEDUPE_SECONDS, subdivision / 2 - 1e-6);
  const strums: StrumNote[] = [];

  for (const e of events) {
    const start = e.time;
    const end = Math.min(duration, e.time + e.duration);
    if (start >= duration || end <= start) continue;
    strums.push({ time: start, chord: e.chord, isChange: true });

    const targets: number[] = [];
    // Look one beat early so 8th-note midpoints just after the change are found.
    const beats = grid.beatsIn(start - ibi, end, start);
    if (d === 'pro') {
      for (let i = 0; i < beats.length; i++) {
        targets.push(beats[i].time);
        if (eighths) {
          const next = i + 1 < beats.length ? beats[i + 1].time : beats[i].time + ibi;
          targets.push((beats[i].time + next) / 2);
        }
      }
    } else if (d === 'advanced') {
      for (const b of beats) if (b.pos === 0 || b.pos === 2) targets.push(b.time);
    } else if (e.duration > 2 * BEATS_PER_BAR * ibi) {
      for (const b of beats) if (b.pos === 0) targets.push(b.time);
    }
    for (const t of targets) {
      if (t - start < gap || end - t < gap || t >= duration) continue;
      strums.push({ time: t, chord: e.chord, isChange: false });
    }
  }

  strums.sort((a, b) => a.time - b.time || Number(b.isChange) - Number(a.isChange));
  const out: StrumNote[] = [];
  for (const s of strums) {
    if (s.time < 0 || s.time >= duration) continue;
    const prev = out[out.length - 1];
    if (prev && s.time - prev.time < STRUM_DEDUPE_SECONDS) {
      if (s.isChange && !prev.isChange) out[out.length - 1] = s;
      continue;
    }
    out.push(s);
  }
  return out;
}

/* ------------------------------------- chord labels ------------------------------------- */

/**
 * Reduce a chord label to its major or minor triad: "Am7" -> "Am", "Cmaj7" -> "C", "Bdim" -> "Bm",
 * "Dsus4" -> "D", "Bb" -> "A#". Unknown labels are returned unchanged; "N" stays "N".
 */
export function simplifyToTriad(label: ChordLabel): ChordLabel {
  const m = /^([A-G])([#b]?)(.*)$/.exec(label.trim());
  if (!m) return label;
  let root = m[1] + (m[2] === '#' ? '#' : '');
  if (m[2] === 'b') root = flatToSharp(m[1]);
  const rest = m[3].split('/')[0];
  const minor = /^(m(?!aj)|min|-|dim|°|o(?!\w))/.test(rest);
  return minor ? `${root}m` : root;
}

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NATURAL_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function flatToSharp(letter: string): string {
  return SHARP_NAMES[(NATURAL_PC[letter] + 11) % 12];
}

/** Absorb every occurrence of a non-main chord into its neighbours (whole-event absorption). */
function absorbRare(events: ChordEvent[]): ChordEvent[] {
  const totals = new Map<ChordLabel, number>();
  let chorded = 0;
  for (const e of events) {
    if (e.chord === NO_CHORD) continue;
    totals.set(e.chord, (totals.get(e.chord) ?? 0) + e.duration);
    chorded += e.duration;
  }
  if (chorded <= 0) return events;
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const main = new Set<ChordLabel>();
  ranked.forEach(([label, t], i) => {
    if (i < BEGINNER_MIN_MAIN_CHORDS || t / chorded >= BEGINNER_MAIN_SHARE) main.add(label);
  });
  if (main.size === totals.size) return events;
  let list = events.map((e) => ({ ...e }));
  for (;;) {
    const i = list.findIndex((e) => e.chord !== NO_CHORD && !main.has(e.chord));
    if (i < 0) break;
    const rare = list[i];
    const prev = i > 0 ? list[i - 1] : null;
    const next = i < list.length - 1 ? list[i + 1] : null;
    const touchPrev = prev && rare.time - (prev.time + prev.duration) <= 0.05 ? prev : null;
    const touchNext = next && next.time - (rare.time + rare.duration) <= 0.05 ? next : null;
    const pick = choose(touchPrev, touchNext, main);
    if (!pick) {
      list.splice(i, 1);
    } else if (pick === touchPrev) {
      pick.duration = rare.time + rare.duration - pick.time;
      list.splice(i, 1);
    } else {
      pick.duration = pick.time + pick.duration - rare.time;
      pick.time = rare.time;
      list.splice(i, 1);
    }
    list = mergeIdentical(list);
  }
  return list;
}

function choose(prev: ChordEvent | null, next: ChordEvent | null, main: Set<ChordLabel>): ChordEvent | null {
  const ok = (e: ChordEvent | null): boolean => !!e && e.chord !== NO_CHORD && main.has(e.chord);
  if (prev && next && ok(prev) && ok(next)) return next.duration > prev.duration ? next : prev;
  if (ok(prev)) return prev;
  if (ok(next)) return next;
  // Only silence (or other rare chords, handled on later iterations) next to it: fall back to
  // the longer touching neighbour, or drop the event if isolated.
  if (prev && next) return next.duration > prev.duration ? next : prev;
  return prev ?? next;
}
