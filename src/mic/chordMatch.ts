/**
 * Chord matching: cosine similarity of a chroma vector against 24 major/minor triad templates.
 * Pure.
 *
 * Templates are harmonic-aware: each chord tone contributes its first six harmonics with
 * geometrically decaying weight, folded onto pitch classes (h2,h4 → octave, h3,h6 → fifth,
 * h5 → major third). That is what a real string produces, so e.g. the strong G in a C chord's
 * spectrum (fifth + 3rd harmonic of C) is expected rather than penalised, and A minor's own
 * 5th harmonic (C#) does not drag it towards A major. Both vectors are square-root compressed
 * before the cosine so one loud string does not dominate.
 *
 * "N" (no chord) when the chroma is empty/flat: best score below `minScore`.
 */
import type { ChordLabel, Difficulty } from '../types';
import { NOTE_NAMES, parseChord } from '../game/chordColors';

export interface ChordMatchOptions {
  /** Best template score below this → best = "N". */
  minScore: number;
  /** The expected chord must score at least this to be OK. */
  minExpectedScore: number;
  /** Expected is OK when its score is within `margin` of the best score. */
  margin: number;
  /**
   * What `chordOk` is when the strum has no recognisable chord (best = "N") but a chord was
   * expected: 'wrong' → false, 'unchecked' → undefined (timing-only judgement).
   */
  unclear: 'wrong' | 'unchecked';
  /** Strums whose chroma window has tonalness below this are treated as "N" (used by `buildStrum`). */
  minTonalness: number;
}

export const CHORD_MATCH_PRESETS: Readonly<Record<Difficulty, Readonly<ChordMatchOptions>>> = Object.freeze({
  beginner: Object.freeze({ minScore: 0.62, minExpectedScore: 0.66, margin: 0.06, unclear: 'unchecked', minTonalness: 0.08 }),
  advanced: Object.freeze({ minScore: 0.66, minExpectedScore: 0.72, margin: 0.03, unclear: 'wrong', minTonalness: 0.1 }),
  pro: Object.freeze({ minScore: 0.7, minExpectedScore: 0.76, margin: 0.015, unclear: 'wrong', minTonalness: 0.12 }),
});

export const DEFAULT_CHORD_MATCH_OPTIONS: Readonly<ChordMatchOptions> = CHORD_MATCH_PRESETS.advanced;

/** Match options for a difficulty: beginner lenient, pro strict. Returns a fresh copy. */
export function chordMatchOptionsFor(d: Difficulty): ChordMatchOptions {
  return { ...(CHORD_MATCH_PRESETS[d] ?? DEFAULT_CHORD_MATCH_OPTIONS) };
}

export interface ChordMatch {
  best: ChordLabel;
  bestScore: number;
  expectedScore?: number;
  chordOk?: boolean;
  /** 0..1 — how clearly `best` wins (0 for "N"). */
  confidence: number;
}

/**
 * Relative harmonic weights h = 1..6 and their pitch-class offsets. The non-octave ones (h3, h5,
 * h6) are halved because `analyzeChroma` already attenuates peaks it can attribute to a lower
 * note's harmonic series.
 */
const HARMONICS: ReadonlyArray<readonly [offset: number, weight: number]> = [
  [0, 1],
  [0, 0.5],
  [7, 0.165],
  [0, 0.25],
  [4, 0.1],
  [7, 0.08],
];
/** Tone weights: root, third, fifth (guitar voicings double the root). */
const TONE_WEIGHTS = [1, 0.85, 0.85];

export interface ChordTemplate {
  label: ChordLabel;
  root: number;
  minor: boolean;
  /** Square-root-compressed, L2-normalised. */
  vector: Float32Array;
}

function buildTemplate(root: number, minor: boolean): ChordTemplate {
  const raw = new Float64Array(12);
  const tones = [0, minor ? 3 : 4, 7];
  tones.forEach((iv, t) => {
    for (const [off, w] of HARMONICS) raw[(root + iv + off) % 12] += TONE_WEIGHTS[t] * w;
  });
  const vector = new Float32Array(12);
  let norm = 0;
  for (let i = 0; i < 12; i++) {
    vector[i] = Math.sqrt(raw[i]);
    norm += vector[i] * vector[i];
  }
  norm = Math.sqrt(norm);
  for (let i = 0; i < 12; i++) vector[i] /= norm;
  return { label: NOTE_NAMES[root] + (minor ? 'm' : ''), root, minor, vector };
}

/** The 24 templates: C…B majors, then Cm…Bm. */
export const CHORD_TEMPLATES: readonly ChordTemplate[] = [
  ...NOTE_NAMES.map((_, r) => buildTemplate(r, false)),
  ...NOTE_NAMES.map((_, r) => buildTemplate(r, true)),
];

const TEMPLATE_BY_LABEL = new Map(CHORD_TEMPLATES.map((t) => [t.label, t]));

/** Cosine scores of `chroma` against all 24 templates (same order as CHORD_TEMPLATES). */
export function chordScores(chroma: ArrayLike<number>): Float32Array {
  const scores = new Float32Array(CHORD_TEMPLATES.length);
  const c = new Float64Array(12);
  let norm = 0;
  for (let i = 0; i < 12; i++) {
    const v = Math.sqrt(Math.max(0, chroma[i] ?? 0));
    c[i] = v;
    norm += v * v;
  }
  if (!(norm > 1e-12)) return scores;
  norm = Math.sqrt(norm);
  CHORD_TEMPLATES.forEach((t, j) => {
    let dot = 0;
    for (let i = 0; i < 12; i++) dot += c[i] * t.vector[i];
    scores[j] = dot / norm;
  });
  return scores;
}

/**
 * Match a chroma vector. `expected` may be any label `parseChord` understands ("Bb", "Am7" …
 * reduce to the triad); "N"/null/unknown → no `chordOk`.
 *
 * chordOk = expectedScore ≥ minExpectedScore AND (expected is best OR best − expected ≤ margin).
 * When the strum has no recognisable chord (best "N"), chordOk follows `opts.unclear`.
 */
export function matchChord(
  chroma: ArrayLike<number>,
  expected?: ChordLabel | null,
  opts: Partial<ChordMatchOptions> = {},
): ChordMatch {
  const o = { ...DEFAULT_CHORD_MATCH_OPTIONS, ...opts };
  const scores = chordScores(chroma);
  let bi = -1;
  let bs = -Infinity;
  let second = -Infinity;
  for (let j = 0; j < scores.length; j++) {
    if (scores[j] > bs) {
      second = bs;
      bs = scores[j];
      bi = j;
    } else if (scores[j] > second) second = scores[j];
  }
  const isN = !(bs >= o.minScore);
  const best = isN ? 'N' : CHORD_TEMPLATES[bi].label;
  const bestScore = Math.max(0, bs);
  const confidence = isN
    ? 0
    : clamp01(0.5 * clamp01((bs - o.minScore) / (1 - o.minScore)) + 0.5 * clamp01((bs - second) / 0.08));

  const res: ChordMatch = { best, bestScore, confidence };
  const exp = expected ? parseChord(expected) : null;
  const tmpl = exp ? TEMPLATE_BY_LABEL.get(exp.label) : undefined;
  if (tmpl) {
    const es = scores[CHORD_TEMPLATES.indexOf(tmpl)];
    res.expectedScore = es;
    if (isN) {
      res.chordOk = o.unclear === 'wrong' ? false : undefined;
      if (res.chordOk === undefined) delete res.chordOk;
    } else {
      res.chordOk = es >= o.minExpectedScore && (best === tmpl.label || bs - es <= o.margin);
    }
  }
  return res;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
