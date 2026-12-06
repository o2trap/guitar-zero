/**
 * Audio-based chord-sheet aligner (pure, no DOM / WASM): lines a pasted chord sheet up with the
 * per-beat chord evidence the analyser computes (`ChordScores`, from
 * `analyzeAudioRaw(…, { includeScores: true })`).
 *
 * Model: a left-to-right hidden semi-Markov model (segmental Viterbi / DTW) over the analysis frames
 * (one per beat). The hidden states are the positions of the sheet's chord sequence:
 *
 *   [intro filler] → chord 1 → (gap filler) → chord 2 → … → chord K → [outro filler]
 *
 *  - A chord segment covers d >= 1 frames (a soft minimum of one beat) and scores the sum of its
 *    frames' emission log-likelihoods for the chord's label (the best of the exact label and its
 *    nearest relatives — triad ↔ 7th — minus a small penalty, so a sheet's "G" still fits a G7) plus a
 *    log-normal duration prior: centred on the sheet's bar-notation beats when it has them (strong),
 *    otherwise on the song's average chord length (weak; segments much shorter than average cost
 *    more, which keeps a sheet chord from being squeezed into one beat to fit; breaks ties such as "G G").
 *  - Transitions: advance by one (free), skip one chord (penalty), or drop into a "gap" filler.
 *  - Filler states (intro, outro, gaps) absorb music the sheet doesn't cover (count-ins, an intro the
 *    sheet left out, a break) frame by frame: each frame scores max(N, best chord − penalty), and the
 *    output keeps the automatic (free decoding) chord labels there, which is "N" for silence/drums.
 *
 * Section-aware mode: the sheet's sections (each repeat pass is its own unit) may be played in any
 * order: at the end of a unit the path may jump to the start of ANY unit (penalty; the next unit in
 * sheet order is free), may start at any unit, and may end inside one (a fade-out). This matches
 * "Verse / Chorus / Verse / Chorus / Bridge / Chorus" when the sheet lists Verse and Chorus once.
 * The strict and section-aware decodings are both run and the better likelihood wins (the
 * section-aware one must beat strict by a margin).
 *
 * Match check: per music frame, the aligned label's log-likelihood is compared with the free
 * (unconstrained) HMM decoding of the same frames ("margin", nats/frame), and the share of the
 * music covered by sheet chords rather than filler is measured ("coverage"):
 *   confidence = coverage * exp(-max(0, margin - 0.75) / 2).
 * On the synthetic suite a correct sheet scores 0.78–0.98, a sheet of another song <= 0.63 (with the
 * threshold at 0.7). When the confidence is low, every transposition (±1..±11 semitones: wrong key,
 * capo confusion) is tried and the best one is suggested if it fits clearly better.
 *
 * Cost: O(states x frames x max segment length); a 4-minute song (480 beats) aligns in ~10–80 ms
 * depending on the sheet's length, the 12-key search in ~10x that.
 */
import type { ChordScores } from '../analysis/essentiaAnalyzer';
import type { ChordEvent, ChordLabel } from '../types';
import { toTrack, NO_CHORD, nearestBeatIndex } from '../chart/track';
import { parseChordToken, transposeLabel, mod12, SHARP_ROOTS } from './chordToken';
import type { ParsedSheet } from './parseSheet';

export type AlignMode = 'strict' | 'sections';

export interface AlignParams {
  /** Penalty (nats) for leaving out one sheet chord. */
  skipPenalty: number;
  /** Penalty for a gap (filler) between two consecutive sheet chords. */
  gapPenalty: number;
  /** Per-frame cost of explaining a frame with filler instead of N (vs the best chord). */
  fillerPenalty: number;
  /** Same, for the intro / outro filler (music before the sheet's first chord or after its last). */
  edgeFillerPenalty: number;
  /** Section-aware: jump from the end of a unit to the start of another than the next one. */
  jumpPenalty: number;
  /** Section-aware: start at a unit other than the first. */
  startPenalty: number;
  /** Section-aware: end inside a unit (fade-out). */
  endPenalty: number;
  /** Section-aware must beat strict by sectionsMargin + sectionsMarginPerFrame * frames nats to be chosen. */
  sectionsMargin: number;
  sectionsMarginPerFrame: number;
  /** Penalty for scoring a chord with a relative (G ↔ G7, Am ↔ Am7) instead of its exact label. */
  familyPenalty: number;
  /** Weight of the log-normal duration prior around the sheet's beat hints. */
  hintWeight: number;
  /** Weight of the log-normal duration prior around the average chord length (no hint). */
  durationWeight: number;
  /** Extra weight of the duration prior for segments SHORTER than the expected length. */
  shortWeight: number;
  /** Change penalty of the free decoding used as the match reference. */
  changePenalty: number;
  /** Longest chord segment, in frames. */
  maxChordFrames: number;
  /** Confidence scale: confidence = coverage * exp(-max(0, margin - marginFloor) / marginScale). */
  marginFloor: number;
  marginScale: number;
  /** Confidence at or above which the sheet "matches" the audio. */
  matchThreshold: number;
  /** Transposition search ('auto'): run when the confidence is below this. */
  searchBelow: number;
  /** A transposition is suggested only when its confidence beats the sheet's by this much. */
  suggestGain: number;
}

export const DEFAULT_ALIGN_PARAMS: AlignParams = {
  skipPenalty: 12,
  gapPenalty: 8,
  fillerPenalty: 2.5,
  edgeFillerPenalty: 2.5,
  jumpPenalty: 8,
  startPenalty: 8,
  endPenalty: 10,
  sectionsMargin: 4,
  sectionsMarginPerFrame: 0.1,
  familyPenalty: 1,
  hintWeight: 2,
  durationWeight: 0.4,
  shortWeight: 3,
  changePenalty: 2,
  maxChordFrames: 96,
  marginFloor: 0.75,
  marginScale: 2,
  matchThreshold: 0.7,
  searchBelow: 0.85,
  suggestGain: 0.15,
};

export interface HmmAlignOptions {
  /** 'auto' (default): strict and section-aware, best likelihood wins. */
  mode?: 'auto' | AlignMode;
  /**
   * Try other transpositions: 'auto' (default) only when the sheet doesn't match, 'always', 'never'.
   */
  transposeSearch?: 'auto' | 'always' | 'never';
  /** Map a frame time (input-audio seconds) to song time. Default identity (file songs). */
  toSongTime?: (t: number) => number;
  /** Beat grid (song time) to snap chord boundaries to. */
  beats?: readonly number[];
  /** Song duration (song time). Default: end of the last frame. */
  duration?: number;
  /** Seconds per beat in song time (to read bar-notation beat hints). Default: median frame length. */
  beatSeconds?: number;
  params?: Partial<AlignParams>;
  /**
   * Labels for music the sheet doesn't cover (filler): 'auto' (default) keeps the automatic chord
   * decoding there, 'none' writes "N".
   */
  fillerLabels?: 'auto' | 'none';
}

export interface TransposeSuggestion {
  /** Semitones to add to the sheet (-5..+6). */
  semitones: number;
  confidence: number;
  matches: boolean;
}

export interface SheetAlignment {
  /** Timed chords, song time, contiguous over [0, duration], boundaries on beats. */
  chords: ChordEvent[];
  mode: AlignMode;
  /** 0..1: how well the sheet fits the audio. */
  confidence: number;
  /** confidence >= matchThreshold. */
  matches: boolean;
  /** Mean log-likelihood deficit per music frame vs the free decoding (nats; lower is better). */
  margin: number;
  /** Share of the music frames covered by sheet chords (not filler). */
  coverage: number;
  /** Log-likelihood of the chosen decoding (including penalties). */
  score: number;
  /** Semitones applied on top of the sheet for this alignment (0 unless asked). */
  transpose: number;
  /** Section-aware jumps used (0 in strict mode). */
  jumps: number;
  /** Scores of both decodings (null when not run). */
  modeScores: { strict: number | null; sections: number | null };
  /** When the sheet doesn't match as given: the best other transposition, if it fits better. */
  suggestion?: TransposeSuggestion;
}

/* ------------------------------------------------------------------------------------------ */
/* Evidence                                                                                    */
/* ------------------------------------------------------------------------------------------ */

const NEG = -1e15;
const SILENT_LL = -49;

interface Evidence {
  F: number;
  V: number;
  ll: Float32Array;
  vocab: readonly ChordLabel[];
  index: Map<string, number>;
  silent: Uint8Array;
  /** Free decoding: label index per frame and its log-likelihood. */
  free: Int32Array;
  freeLL: Float64Array;
  /** Filler emission per frame: gaps, and intro / outro. */
  filler: Float64Array;
  edgeFiller: Float64Array;
  /** Cumulative emission per sheet label (chord segments score in O(1)). */
  cum: Map<string, Float64Array>;
  /** Per-frame emission per sheet label. */
  em: Map<string, Float64Array>;
  p: AlignParams;
  musicFrames: number;
}

function prepare(scores: ChordScores, p: AlignParams): Evidence {
  const V = scores.vocab.length;
  const F = Math.min(scores.frames.length, Math.floor(scores.logLik.length / Math.max(1, V)));
  const ll = scores.logLik;
  const index = new Map<string, number>();
  scores.vocab.forEach((l, i) => index.set(l, i));
  const silent = new Uint8Array(F);
  let musicFrames = 0;
  for (let f = 0; f < F; f++) {
    let mx = NEG;
    for (let v = 1; v < V; v++) mx = Math.max(mx, ll[f * V + v]);
    silent[f] = V > 1 && mx <= SILENT_LL ? 1 : 0;
    if (!silent[f]) musicFrames++;
  }
  // Free decoding: Viterbi over the whole vocabulary, flat change penalty.
  const free = new Int32Array(F);
  const freeLL = new Float64Array(F);
  if (F > 0 && V > 0) {
    let delta = new Float64Array(V);
    let next = new Float64Array(V);
    const back = new Int32Array(F * V);
    for (let v = 0; v < V; v++) delta[v] = ll[v];
    for (let f = 1; f < F; f++) {
      let b = 0;
      for (let v = 1; v < V; v++) if (delta[v] > delta[b]) b = v;
      const change = delta[b] - p.changePenalty;
      for (let v = 0; v < V; v++) {
        const stay = delta[v];
        if (stay >= change) {
          next[v] = stay + ll[f * V + v];
          back[f * V + v] = v;
        } else {
          next[v] = change + ll[f * V + v];
          back[f * V + v] = b;
        }
      }
      [delta, next] = [next, delta];
    }
    let best = 0;
    for (let v = 1; v < V; v++) if (delta[v] > delta[best]) best = v;
    for (let f = F - 1; f >= 0; f--) {
      free[f] = best;
      freeLL[f] = ll[f * V + best];
      best = back[f * V + best];
    }
  }
  const filler = new Float64Array(F);
  const edgeFiller = new Float64Array(F);
  for (let f = 0; f < F; f++) {
    let mx = NEG;
    for (let v = 1; v < V; v++) mx = Math.max(mx, ll[f * V + v]);
    filler[f] = Math.max(ll[f * V], mx - p.fillerPenalty);
    edgeFiller[f] = Math.max(ll[f * V], mx - p.edgeFillerPenalty);
  }
  return { F, V, ll, vocab: scores.vocab, index, silent, free, freeLL, filler, edgeFiller, cum: new Map(), em: new Map(), p, musicFrames };
}

/** Vocabulary indices a sheet label may be scored with, with their penalties. */
function family(label: ChordLabel, ev: Evidence): Array<[number, number]> {
  if (label === NO_CHORD) return [[0, 0]];
  const exact = ev.index.get(label);
  const tok = parseChordToken(label);
  if (!tok || tok.noChord) return [[exact ?? 0, 0]];
  const root = tok.root;
  const minor = tok.vocab === 'm' || tok.vocab === 'm7';
  const r = SHARP_ROOTS[mod12(root)];
  const rel = minor ? [r + 'm', r + 'm7'] : [r, r + '7', r + 'maj7'];
  const out: Array<[number, number]> = [];
  if (exact !== undefined) out.push([exact, 0]);
  for (const name of rel) {
    const i = ev.index.get(name);
    if (i === undefined || i === exact) continue;
    out.push([i, exact === undefined ? 0.25 : ev.p.familyPenalty]);
  }
  if (out.length === 0) {
    // Not in the vocabulary at all: nearest chord with the same root, else N.
    for (let i = 1; i < ev.vocab.length; i++) {
      const t = parseChordToken(ev.vocab[i]);
      if (t && t.root === root) out.push([i, 0.5]);
    }
  }
  return out.length ? out : [[0, 0]];
}

function emissionFor(label: ChordLabel, ev: Evidence): { em: Float64Array; cum: Float64Array } {
  let em = ev.em.get(label);
  let cum = ev.cum.get(label);
  if (em && cum) return { em, cum };
  const fam = family(label, ev);
  em = new Float64Array(ev.F);
  cum = new Float64Array(ev.F + 1);
  for (let f = 0; f < ev.F; f++) {
    let best = NEG;
    for (const [i, pen] of fam) best = Math.max(best, ev.ll[f * ev.V + i] - pen);
    em[f] = best;
    cum[f + 1] = cum[f] + best;
  }
  ev.em.set(label, em);
  ev.cum.set(label, cum);
  return { em, cum };
}

/* ------------------------------------------------------------------------------------------ */
/* Graph + segmental Viterbi                                                                   */
/* ------------------------------------------------------------------------------------------ */

interface UnitChord {
  label: ChordLabel;
  /** Beats hint from bar notation. */
  beats?: number;
}

interface Node {
  fill: boolean;
  /** Intro / outro filler (uses `edgeFillerPenalty`). */
  edge?: boolean;
  label: ChordLabel;
  /** Duration log-prior by frame count (chord nodes). */
  dur?: Float64Array;
  /** For reporting: unit index and position (chord nodes). */
  unit: number;
  pos: number;
}

interface Edge {
  /** Source node, or -1 for the start of the song. */
  from: number;
  pen: number;
}

interface Graph {
  nodes: Node[];
  preds: Edge[][];
  ends: Edge[];
}

/** Log-normal duration prior around `center` frames; segments shorter than it cost `short`x more. */
function durationPrior(center: number, weight: number, short: number, maxD: number): Float64Array {
  const out = new Float64Array(maxD + 1);
  out[0] = NEG;
  for (let d = 1; d <= maxD; d++) {
    const x = Math.log(d / center);
    out[d] = -weight * (x < 0 ? short : 1) * x * x;
  }
  return out;
}

function buildGraph(units: UnitChord[][], jumps: boolean, ev: Evidence, framesPerBeat: number, avgFrames: number, maxD: number): Graph {
  const p = ev.p;
  const nodes: Node[] = [];
  const preds: Edge[][] = [];
  const add = (n: Node): number => {
    nodes.push(n);
    preds.push([]);
    return nodes.length - 1;
  };
  const priors = new Map<string, Float64Array>();
  const prior = (beats: number | undefined): Float64Array => {
    const key = beats ? `h${beats}` : 'avg';
    let a = priors.get(key);
    if (!a) {
      a = beats ? durationPrior(Math.max(0.5, beats * framesPerBeat), p.hintWeight, 1, maxD) : durationPrior(Math.max(1, avgFrames), p.durationWeight, p.shortWeight, maxD);
      priors.set(key, a);
    }
    return a;
  };
  const intro = add({ fill: true, edge: true, label: NO_CHORD, unit: -1, pos: -1 });
  preds[intro].push({ from: -1, pen: 0 });
  const chord: number[][] = [];
  const gap: number[][] = [];
  units.forEach((u, ui) => {
    chord.push(u.map((c, j) => add({ fill: false, label: c.label, dur: prior(c.beats), unit: ui, pos: j })));
    gap.push(u.map((_, j) => add({ fill: true, label: NO_CHORD, unit: ui, pos: j })));
  });
  const outro = add({ fill: true, edge: true, label: NO_CHORD, unit: -1, pos: -1 });
  const last = (ui: number) => chord[ui][chord[ui].length - 1];
  const lastGap = (ui: number) => gap[ui][gap[ui].length - 1];
  const ends: Edge[] = [];
  const m = units.length;

  for (let ui = 0; ui < m; ui++) {
    const len = units[ui].length;
    for (let j = 0; j < len; j++) {
      const n = chord[ui][j];
      const e = preds[n];
      preds[gap[ui][j]].push({ from: n, pen: p.gapPenalty });
      if (j > 0) {
        e.push({ from: chord[ui][j - 1], pen: 0 }, { from: gap[ui][j - 1], pen: 0 });
        if (j > 1) e.push({ from: chord[ui][j - 2], pen: p.skipPenalty });
      }
    }
    // Unit start.
    const s = chord[ui][0];
    if (ui === 0) preds[s].push({ from: -1, pen: 0 }, { from: intro, pen: 0 });
    else {
      preds[s].push({ from: last(ui - 1), pen: 0 }, { from: lastGap(ui - 1), pen: 0 });
      if (jumps) preds[s].push({ from: -1, pen: p.startPenalty }, { from: intro, pen: p.startPenalty });
    }
    if (jumps) {
      for (let vi = 0; vi < m; vi++) {
        if (vi === ui - 1) continue;
        preds[s].push({ from: last(vi), pen: p.jumpPenalty }, { from: lastGap(vi), pen: p.jumpPenalty });
      }
    }
    // Skipping the first chord of a unit.
    if (len > 1) {
      const s2 = chord[ui][1];
      if (ui === 0) preds[s2].push({ from: -1, pen: p.skipPenalty }, { from: intro, pen: p.skipPenalty });
      else preds[s2].push({ from: last(ui - 1), pen: p.skipPenalty });
    }
  }
  // Outro + ends.
  const lu = m - 1;
  preds[outro].push({ from: last(lu), pen: 0 }, { from: lastGap(lu), pen: 0 });
  ends.push({ from: outro, pen: 0 }, { from: last(lu), pen: 0 });
  if (units[lu].length > 1) {
    preds[outro].push({ from: chord[lu][units[lu].length - 2], pen: p.skipPenalty });
    ends.push({ from: chord[lu][units[lu].length - 2], pen: p.skipPenalty });
  }
  if (jumps) {
    for (let ui = 0; ui < lu; ui++) {
      preds[outro].push({ from: last(ui), pen: 0 }, { from: lastGap(ui), pen: 0 });
      ends.push({ from: last(ui), pen: 0 });
    }
    for (let ui = 0; ui < m; ui++) for (let j = 0; j < units[ui].length - 1; j++) ends.push({ from: chord[ui][j], pen: p.endPenalty });
  }
  return { nodes, preds, ends };
}

interface Segment {
  node: number;
  start: number;
  end: number;
}

interface Decoding {
  score: number;
  segments: Segment[];
}

/** Segmental Viterbi over the graph. Chord nodes: segments of 1..maxD frames; filler: frame by frame. */
function decode(g: Graph, ev: Evidence, maxD: number): Decoding {
  const F = ev.F;
  const N = g.nodes.length;
  const W = F + 1;
  const dp = new Float64Array(N * W).fill(NEG);
  const inc = new Float64Array(N * W).fill(NEG);
  const incFrom = new Int32Array(N * W).fill(-2);
  const back = new Int32Array(N * W);
  const cums = g.nodes.map((n) => (n.fill ? null : emissionFor(n.label, ev).cum));

  const computeIncoming = (e: number) => {
    for (let n = 0; n < N; n++) {
      let best = NEG;
      let from = -2;
      for (const ed of g.preds[n]) {
        const v = ed.from < 0 ? (e === 0 ? -ed.pen : NEG) : dp[ed.from * W + e] - ed.pen;
        if (v > best) {
          best = v;
          from = ed.from;
        }
      }
      inc[n * W + e] = best;
      incFrom[n * W + e] = from;
    }
  };
  computeIncoming(0);
  for (let e = 1; e <= F; e++) {
    for (let n = 0; n < N; n++) {
      const row = n * W;
      const node = g.nodes[n];
      if (node.fill) {
        const a = dp[row + e - 1];
        const b = inc[row + e - 1];
        if (a <= NEG / 2 && b <= NEG / 2) continue;
        const x = (node.edge ? ev.edgeFiller : ev.filler)[e - 1];
        if (a >= b) {
          dp[row + e] = a + x;
          back[row + e] = 0;
        } else {
          dp[row + e] = b + x;
          back[row + e] = 1;
        }
        continue;
      }
      const cum = cums[n]!;
      const dur = node.dur!;
      const ce = cum[e];
      let best = NEG;
      let bestD = 0;
      const dMax = Math.min(maxD, e);
      for (let d = 1; d <= dMax; d++) {
        const s = e - d;
        const v = inc[row + s];
        if (v <= NEG / 2) continue;
        const x = v + ce - cum[s] + dur[d];
        if (x > best) {
          best = x;
          bestD = d;
        }
      }
      if (bestD > 0) {
        dp[row + e] = best;
        back[row + e] = bestD;
      }
    }
    if (e < F) computeIncoming(e);
  }

  let best = NEG;
  let at = -1;
  for (const ed of g.ends) {
    const v = dp[ed.from * W + F] - ed.pen;
    if (v > best) {
      best = v;
      at = ed.from;
    }
  }
  const segments: Segment[] = [];
  if (at < 0 || best <= NEG / 2) return { score: NEG, segments };
  let n = at;
  let e = F;
  let guard = 0;
  while (e > 0 && guard++ < 10 * (F + N + 10)) {
    const row = n * W;
    if (g.nodes[n].fill) {
      let s = e;
      while (s > 0 && back[row + s] === 0) s--;
      // back[row + s] === 1: the filler started at frame s - 1.
      const start = Math.max(0, s - 1);
      segments.push({ node: n, start, end: e });
      const from = incFrom[row + start];
      if (from < 0) break;
      n = from;
      e = start;
    } else {
      const d = back[row + e];
      const s = e - d;
      segments.push({ node: n, start: s, end: e });
      const from = incFrom[row + s];
      if (from < 0) break;
      n = from;
      e = s;
    }
  }
  segments.reverse();
  return { score: best, segments };
}

/* ------------------------------------------------------------------------------------------ */
/* Public API                                                                                  */
/* ------------------------------------------------------------------------------------------ */

interface Run {
  mode: AlignMode;
  score: number;
  segments: Segment[];
  graph: Graph;
  modeScores: { strict: number | null; sections: number | null };
}

function unitsOf(sheet: Pick<ParsedSheet, 'sections'>, transpose: number, mode: AlignMode): UnitChord[][] {
  const units: UnitChord[][] = [];
  for (const s of sheet.sections) {
    if (s.chords.length === 0) continue;
    for (let r = 0; r < Math.max(1, s.repeat); r++) {
      units.push(s.chords.map((c) => ({ label: transpose ? transposeLabel(c.label, transpose) : c.label, ...(c.beats ? { beats: c.beats } : {}) })));
    }
  }
  if (mode === 'strict') return units.length ? [units.flat()] : [];
  return units;
}

function runOnce(sheet: Pick<ParsedSheet, 'sections'>, ev: Evidence, transpose: number, mode: 'auto' | AlignMode, framesPerBeat: number): Run | null {
  const strictUnits = unitsOf(sheet, transpose, 'strict');
  if (strictUnits.length === 0 || ev.F === 0) return null;
  const K = strictUnits[0].length;
  const avgFrames = Math.max(1, ev.musicFrames / K);
  let maxHint = 0;
  for (const c of strictUnits[0]) maxHint = Math.max(maxHint, (c.beats ?? 0) * framesPerBeat);
  const maxD = Math.max(1, Math.min(ev.F, Math.max(16, Math.ceil(3 * maxHint), Math.ceil(4 * avgFrames), Math.min(ev.p.maxChordFrames, ev.F))));
  const modeScores: Run['modeScores'] = { strict: null, sections: null };
  let strict: Run | null = null;
  if (mode !== 'sections') {
    const g = buildGraph(strictUnits, false, ev, framesPerBeat, avgFrames, maxD);
    const d = decode(g, ev, maxD);
    modeScores.strict = d.score;
    strict = { mode: 'strict', score: d.score, segments: d.segments, graph: g, modeScores };
  }
  let sections: Run | null = null;
  if (mode !== 'strict') {
    const units = unitsOf(sheet, transpose, 'sections');
    // Average chord length for the section-aware model: from the free decoding (the number of
    // chords played is unknown when sections repeat).
    const freeAvg = freeAverageFrames(ev);
    const g = buildGraph(units, true, ev, framesPerBeat, freeAvg, maxD);
    const d = decode(g, ev, maxD);
    modeScores.sections = d.score;
    sections = { mode: 'sections', score: d.score, segments: d.segments, graph: g, modeScores };
  }
  if (!strict) return sections;
  if (!sections) return strict;
  return sections.score > strict.score + ev.p.sectionsMargin + ev.p.sectionsMarginPerFrame * ev.F ? sections : strict;
}

function freeAverageFrames(ev: Evidence): number {
  let changes = 0;
  for (let f = 1; f < ev.F; f++) if (ev.free[f] !== ev.free[f - 1] && !ev.silent[f]) changes++;
  return Math.max(1, Math.min(16, ev.musicFrames / Math.max(1, changes + 1)));
}

interface Assessed {
  run: Run;
  labels: ChordLabel[];
  fromSheet: Uint8Array;
  margin: number;
  coverage: number;
  confidence: number;
  matches: boolean;
  jumps: number;
}

function assess(run: Run, ev: Evidence, fillerLabels: boolean): Assessed {
  const F = ev.F;
  const labels: ChordLabel[] = new Array(F);
  const fromSheet = new Uint8Array(F);
  let deficit = 0;
  let covered = 0;
  let jumps = 0;
  let prevUnit = -1;
  for (const seg of run.segments) {
    const node = run.graph.nodes[seg.node];
    if (!node.fill) {
      if (node.pos === 0 && prevUnit >= 0 && node.unit !== prevUnit + 1) jumps++;
      if (node.pos === 0 && prevUnit < 0 && node.unit !== 0) jumps++;
      prevUnit = node.unit;
      const { em } = emissionFor(node.label, ev);
      for (let f = seg.start; f < seg.end; f++) {
        labels[f] = node.label;
        fromSheet[f] = 1;
        if (!ev.silent[f]) {
          deficit += Math.max(0, ev.freeLL[f] - em[f]);
          covered++;
        }
      }
    } else {
      for (let f = seg.start; f < seg.end; f++) {
        labels[f] = fillerLabels ? (ev.vocab[ev.free[f]] ?? NO_CHORD) : NO_CHORD;
        if (!ev.silent[f]) deficit += Math.max(0, ev.freeLL[f] - (node.edge ? ev.edgeFiller : ev.filler)[f]);
      }
    }
  }
  for (let f = 0; f < F; f++) if (labels[f] === undefined) labels[f] = NO_CHORD;
  const music = Math.max(1, ev.musicFrames);
  const margin = deficit / music;
  const coverage = covered / music;
  const p = ev.p;
  const confidence = Math.max(0, Math.min(1, coverage * Math.exp(-Math.max(0, margin - p.marginFloor) / p.marginScale)));
  return { run, labels, fromSheet, margin, coverage, confidence, matches: confidence >= p.matchThreshold, jumps: run.mode === 'sections' ? jumps : 0 };
}

function toEvents(a: Assessed, scores: ChordScores, ev: Evidence, opts: HmmAlignOptions): ChordEvent[] {
  const map = opts.toSongTime ?? ((t: number) => t);
  const frames = scores.frames;
  const F = ev.F;
  const duration = opts.duration ?? (F > 0 ? map(frames[F - 1].end) : 0);
  const beats = opts.beats && opts.beats.length > 0 ? opts.beats : null;
  // Blocks in frame units: one per sheet segment, one per automatic label run inside filler.
  const blocks: Array<{ start: number; end: number; chord: ChordLabel }> = [];
  for (const seg of a.run.segments) {
    const node = a.run.graph.nodes[seg.node];
    if (!node.fill) {
      blocks.push({ start: seg.start, end: seg.end, chord: node.label });
      continue;
    }
    let s = seg.start;
    for (let f = seg.start + 1; f <= seg.end; f++) {
      if (f === seg.end || a.labels[f] !== a.labels[s]) {
        blocks.push({ start: s, end: f, chord: a.labels[s] });
        s = f;
      }
    }
  }
  // Frame boundary → song time, snapped to the nearest beat when one is within ~half a frame.
  const boundary = (f: number): number => {
    if (f <= 0) return 0;
    if (f >= F) return duration;
    const t = map(frames[f].start);
    if (!beats) return t;
    const tol = Math.max(0.05, 0.45 * (map(frames[f].end) - t));
    const i = nearestBeatIndex(t, beats);
    return i >= 0 && Math.abs(beats[i] - t) <= tol ? beats[i] : t;
  };
  const events: ChordEvent[] = [];
  let t0 = 0;
  for (const b of blocks) {
    const t1 = Math.max(t0, boundary(b.end));
    if (t1 - t0 > 1e-6) events.push({ time: t0, duration: t1 - t0, chord: b.chord });
    t0 = t1;
  }
  return toTrack(events, duration);
}

function normSemitones(t: number): number {
  const m = mod12(t);
  return m > 6 ? m - 12 : m;
}

function medianFrameSeconds(scores: ChordScores, map: (t: number) => number): number {
  const d = scores.frames.map((f) => map(f.end) - map(f.start)).filter((x) => x > 0).sort((a, b) => a - b);
  return d.length ? d[d.length >> 1] : 0.5;
}

/**
 * Align a parsed chord sheet to the analysis scores of the song's audio. Pure and synchronous
 * (a 4-minute song takes tens of milliseconds; the transposition search ~12x that).
 */
export function hmmAlignScores(sheet: Pick<ParsedSheet, 'sections'>, scores: ChordScores, opts: HmmAlignOptions = {}): SheetAlignment {
  const p: AlignParams = { ...DEFAULT_ALIGN_PARAMS, ...opts.params };
  const ev = prepare(scores, p);
  const map = opts.toSongTime ?? ((t: number) => t);
  const frameSec = medianFrameSeconds(scores, map);
  const framesPerBeat = opts.beatSeconds && opts.beatSeconds > 0 ? opts.beatSeconds / frameSec : 1;
  const mode = opts.mode ?? 'auto';
  const duration = opts.duration ?? (ev.F > 0 ? map(scores.frames[ev.F - 1].end) : 0);

  const base = runOnce(sheet, ev, 0, mode, framesPerBeat);
  if (!base) {
    return {
      chords: toTrack([], duration),
      mode: 'strict',
      confidence: 0,
      matches: false,
      margin: Infinity,
      coverage: 0,
      score: NEG,
      transpose: 0,
      jumps: 0,
      modeScores: { strict: null, sections: null },
    };
  }
  const a = assess(base, ev, opts.fillerLabels !== 'none');
  const result: SheetAlignment = {
    chords: toEvents(a, scores, ev, { ...opts, duration }),
    mode: base.mode,
    confidence: a.confidence,
    matches: a.matches,
    margin: a.margin,
    coverage: a.coverage,
    score: base.score,
    transpose: 0,
    jumps: a.jumps,
    modeScores: base.modeScores,
  };
  const search = opts.transposeSearch ?? 'auto';
  if (search === 'always' || (search === 'auto' && a.confidence < p.searchBelow)) {
    let best: Assessed | null = null;
    let bestT = 0;
    for (let t = 1; t < 12; t++) {
      const r = runOnce(sheet, ev, t, mode, framesPerBeat);
      if (!r) continue;
      if (!best || r.score > best.run.score) {
        best = assess(r, ev, opts.fillerLabels !== 'none');
        bestT = t;
      }
    }
    if (best && best.run.score > base.score && best.confidence >= a.confidence + p.suggestGain) {
      result.suggestion = { semitones: normSemitones(bestT), confidence: best.confidence, matches: best.matches };
    }
  }
  return result;
}

/** Align with a transposition applied on top of the sheet (e.g. after accepting a suggestion). */
export function hmmAlignTransposed(sheet: Pick<ParsedSheet, 'sections'>, scores: ChordScores, semitones: number, opts: HmmAlignOptions = {}): SheetAlignment {
  const shifted = {
    sections: sheet.sections.map((s) => ({ ...s, chords: s.chords.map((c) => ({ ...c, label: transposeLabel(c.label, semitones) })) })),
  };
  const r = hmmAlignScores(shifted, scores, { ...opts, transposeSearch: 'never' });
  return { ...r, transpose: semitones };
}
