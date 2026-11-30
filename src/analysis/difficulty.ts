/**
 * Derive a playable chord list for a difficulty from the raw analysis chart.
 *
 * Pipeline (each level is derived from the one above it, so easy <= medium <= hard in changes):
 *   hard   = raw events, cleaned (sorted, no overlaps, identical neighbours merged)
 *   medium = hard with changes shorter than ~1 beat absorbed into neighbours
 *   easy   = medium simplified to major/minor triads, rare chords absorbed, and a minimum spacing
 *            between changes of 2 beats (slow), 1 bar (mid tempo) or 2 bars (fast tempo)
 * "N" (no chord) takes part in absorption (so short silences get filled) and is dropped at the end.
 */
import type { Chart, ChordEvent, ChordLabel, Difficulty } from '../types';
import { NO_CHORD, absorbShort, mergeIdentical, normalizeEvents } from './segments';

/** Beat length assumed when the chart has no usable tempo. */
const FALLBACK_BEAT_SECONDS = 0.5;
/** Medium drops changes shorter than this many beats (a bit under 1 to tolerate jitter). */
export const MEDIUM_MIN_BEATS = 0.9;
/** A chord is "main" for easy if it covers at least this share of chorded time... */
export const EASY_MAIN_SHARE = 0.05;
/** ...or is one of the this-many most used chords. */
export const EASY_MIN_MAIN_CHORDS = 3;

/** Minimum beats between changes on easy, by tempo. */
export function easyMinBeats(bpm: number): number {
  if (!(bpm > 0) || bpm <= 90) return 2;
  if (bpm <= 140) return 4;
  return 8;
}

export function chartForDifficulty(chart: Chart, d: Difficulty): ChordEvent[] {
  const bpm = chart.beat?.bpm ?? 0;
  const beat = bpm > 0 && Number.isFinite(bpm) ? 60 / bpm : FALLBACK_BEAT_SECONDS;

  const hard = mergeIdentical(normalizeEvents(chart.chords, chart.duration > 0 ? chart.duration : undefined));
  if (d === 'hard') return finish(hard);

  const medium = absorbShort(hard, MEDIUM_MIN_BEATS * beat);
  if (d === 'medium') return finish(medium);

  const simplified = mergeIdentical(medium.map((e) => ({ ...e, chord: simplifyToTriad(e.chord) })));
  const mainOnly = absorbRare(simplified);
  // Slightly under the nominal spacing so changes that land exactly on the grid survive jitter.
  const easy = absorbShort(mainOnly, easyMinBeats(bpm) * beat * 0.95);
  return finish(easy);
}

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
    if (i < EASY_MIN_MAIN_CHORDS || t / chorded >= EASY_MAIN_SHARE) main.add(label);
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
  const ok = (e: ChordEvent | null): e is ChordEvent => !!e && e.chord !== NO_CHORD && main.has(e.chord);
  if (ok(prev) && ok(next)) return next.duration > prev.duration ? next : prev;
  if (ok(prev)) return prev;
  if (ok(next)) return next;
  // Only silence (or other rare chords, handled on later iterations) next to it: fall back to
  // the longer touching neighbour, or drop the event if isolated.
  if (prev && next) return next.duration > prev.duration ? next : prev;
  return prev ?? next;
}

/** Drop "N", guarantee sorted, non-overlapping, positive-length output. */
function finish(events: ChordEvent[]): ChordEvent[] {
  return normalizeEvents(events.filter((e) => e.chord !== NO_CHORD));
}
