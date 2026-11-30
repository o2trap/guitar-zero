/**
 * Chord vocabulary, chroma templates, key prior and Viterbi (HMM) decoding over beat-synchronous
 * chroma frames. Pure functions (no WASM); the analyser feeds it frames from chroma.ts + beatSync.ts.
 *
 * Model (Chordino-like):
 *  - States: "N" + 12 roots x {maj, min, 7, maj7, m7} (or maj/min only), plus 12 internal power-chord
 *    states (root + fifth, `powerChordPenalty`) that are reported as the major triad: a third-less
 *    chord is "major" in the majmin convention, and without them it falls to whichever 3- or 4-note
 *    chord the key prior or a stray note favours (C#5 -> C#m in a song estimated in C# minor,
 *    B5 -> Gmaj7).
 *  - Emission score of chord c on frame f:
 *        s(c, f) = cos(treble_f, T_c) + bassWeight * bass(c, f) + qualityPrior(c)
 *    T_c = chord-note template where every note also contributes its first partials with geometric
 *    decay (`harmonicDecay`), so residual harmonics in the chroma don't pull towards the wrong chord;
 *    bass(c, f) = share of the bass chroma on the chord's root, with partial credit for the 3rd/5th
 *    (inversions such as F/A still resolve to F) and the 7th; qualityPrior slightly penalises 7th
 *    chords so a passing melody note doesn't turn every triad into a 7th.
 *    log p(f | c) = sharpness * s(c, f). "N" scores a constant; silent frames force "N". On weak
 *    frames (salience < `weakSalience`: staccato chops, decays) the chord scores are shrunk towards
 *    their mean, so those frames follow the transition model (keep the chord) instead of voting.
 *  - Transitions: stay with probability exp(-dt / meanChordSeconds) for a frame lasting dt song
 *    seconds (strong self-transition => no chord flicker, short chords cost two transitions). A
 *    change goes to chord j with probability proportional to exp(keyPrior * diatonic(j, key)):
 *    diatonic chords of the estimated key (and common borrowed chords) are favoured, never forced.
 *  - Viterbi gives the jointly most likely label sequence. Afterwards a decoded minor run whose mean
 *    chroma has no third at all (`thirdlessMajor`) is reported as major.
 *
 * ANALYSIS_VERSION 3 defaults (power states, weak-frame carry, third-less runs -> major, m7 penalty
 * 0.05, key prior 2) were chosen on GuitarSet players 00-02 with scripts/benchmark/tune-offline.mjs
 * and checked on held-out players 03-05; see docs/BENCHMARK.md "Offline tuning".
 */

export type Quality = '' | 'm' | '7' | 'maj7' | 'm7';
export const SEVENTH_QUALITIES: readonly Quality[] = ['', 'm', '7', 'maj7', 'm7'];
export const TRIAD_QUALITIES: readonly Quality[] = ['', 'm'];

export const NOTE_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/** Qualities the decoder has states for: the vocabulary plus internal power chords ("5", root + fifth). */
export type StateQuality = Quality | '5';

const INTERVALS: Record<StateQuality, number[]> = {
  '5': [0, 7],
  '': [0, 4, 7],
  m: [0, 3, 7],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
};

export interface ChordState {
  label: string;
  root: number; // -1 for N
  quality: Quality | null;
}

/** A decoder state; power-chord states ('5') carry the major triad's label. */
interface ModelState {
  label: string;
  root: number;
  quality: StateQuality | null;
}

/** Decoder states: the vocabulary, plus 12 power-chord states when enabled. */
function modelStates(o: ChordModelOptions): ModelState[] {
  const out: ModelState[] = chordStates(o.vocabulary);
  if (o.powerChordPenalty !== null) {
    for (let r = 0; r < 12; r++) out.push({ label: NOTE_NAMES_SHARP[r], root: r, quality: '5' });
  }
  return out;
}

export interface Key {
  tonic: number;
  minor: boolean;
  /** 0..1, how clearly the key was detected (scales the key prior). */
  strength: number;
}

export interface ChordModelOptions {
  vocabulary: 'sevenths' | 'majmin';
  /** Template partial decay (0 = plain chord-note templates). */
  harmonicDecay: number;
  /** Weight of the bass-root evidence relative to the treble cosine. */
  bassWeight: number;
  /** Log-likelihood scale applied to the score. */
  sharpness: number;
  /** Score penalty for 7th chords (makes a 7th win only on clear evidence). */
  seventhPenalty: number;
  /** Log bonus on transitions into diatonic chords of the estimated key (0 = no key prior). */
  keyPrior: number;
  /** Expected chord length in song seconds (sets the self-transition probability). */
  meanChordSeconds: number;
  /** Score of "N" (in cosine units) on non-silent frames. */
  noChordScore: number;
  /** Extra "N" score on frames whose salience is far below the song's typical level. */
  lowSalienceBonus: number;
  /** Salience under which "N" gets the full `lowSalienceBonus` (linear ramp up to twice this). */
  lowSalience: number;
  /** Per-frame score bonus for chords diatonic to the estimated key (emission-level key prior). */
  keyEmission: number;
  /** Decode with Viterbi (else frame-wise argmax). */
  viterbi: boolean;
  /** Score penalty for maj7 / m7 chords; defaults to `seventhPenalty` when undefined. */
  maj7Penalty?: number;
  m7Penalty?: number;
  /** Bass credit for the chord's third / fifth (inversions), relative to 1 for the root. */
  bassThird: number;
  bassFifth: number;
  /**
   * Power-chord states (root + fifth, no third) with this score penalty; null = none. They are
   * reported as the major triad (a third-less chord is "major" in the majmin reduction).
   */
  powerChordPenalty: number | null;
  /**
   * Frames whose salience is below this get their chord-score differences scaled down by
   * salience / weakSalience (0 = off): weak frames (chops, decays) then follow the transition
   * model, i.e. carry the surrounding chord, instead of voting for whatever residue they hold.
   */
  weakSalience: number;
  /**
   * Third-less runs: a decoded minor run (m, m7) whose mean treble chroma has its third
   * (max of b3 and 3) below this fraction of max(root, fifth) is reported as major (m -> "", m7 -> 7):
   * a power chord / open fifth has no minor third, and the majmin convention calls it major. 0 = off.
   */
  thirdlessMajor: number;
}

export const DEFAULT_CHORD_MODEL: ChordModelOptions = {
  vocabulary: 'sevenths',
  harmonicDecay: 0.2,
  bassWeight: 0.5,
  sharpness: 14,
  seventhPenalty: 0.03,
  m7Penalty: 0.05,
  keyPrior: 2,
  meanChordSeconds: 2.5,
  noChordScore: 0.35,
  lowSalienceBonus: 0.5,
  lowSalience: 0.1,
  keyEmission: 0,
  viterbi: true,
  bassThird: 0.35,
  bassFifth: 0.35,
  powerChordPenalty: 0.1,
  weakSalience: 0.7,
  thirdlessMajor: 0.1,
};

export function chordStates(vocabulary: ChordModelOptions['vocabulary']): ChordState[] {
  const qs = vocabulary === 'majmin' ? TRIAD_QUALITIES : SEVENTH_QUALITIES;
  const out: ChordState[] = [{ label: 'N', root: -1, quality: null }];
  for (const q of qs) for (let r = 0; r < 12; r++) out.push({ label: NOTE_NAMES_SHARP[r] + q, root: r, quality: q });
  return out;
}

/** 12-bin template (C = 0), unit L2 norm. */
export function chordTemplate(root: number, quality: StateQuality, harmonicDecay: number): Float32Array {
  const t = new Float32Array(12);
  // Partials 1..4 of each chord note: unison, octave, octave+fifth, two octaves.
  const partialPc = [0, 0, 7, 0];
  for (const iv of INTERVALS[quality]) {
    for (let h = 0; h < partialPc.length; h++) {
      const w = h === 0 ? 1 : Math.pow(harmonicDecay, h);
      if (w <= 0) continue;
      t[(root + iv + partialPc[h]) % 12] += w;
    }
  }
  let n = 0;
  for (let i = 0; i < 12; i++) n += t[i] * t[i];
  n = Math.sqrt(n);
  for (let i = 0; i < 12; i++) t[i] /= n;
  return t;
}

/** Bass weights for a chord: root 1, 5th / 3rd partial credit (inversions), 7th a little. */
function bassProfile(root: number, quality: StateQuality, o: ChordModelOptions): Float32Array {
  const w = new Float32Array(12);
  const iv = INTERVALS[quality];
  if (quality !== '5') w[(root + iv[1]) % 12] = o.bassThird; // third
  w[(root + 7) % 12] = o.bassFifth; // fifth
  if (iv.length > 3) w[(root + iv[3]) % 12] = 0.2; // seventh
  w[root] = 1;
  return w;
}

function qualityPenalty(q: StateQuality | null, o: ChordModelOptions): number {
  if (q === '7') return o.seventhPenalty;
  if (q === 'maj7') return o.maj7Penalty ?? o.seventhPenalty;
  if (q === 'm7') return o.m7Penalty ?? o.seventhPenalty;
  if (q === '5') return o.powerChordPenalty ?? 0;
  return 0;
}

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
/** Natural minor plus the raised 7th (harmonic minor: V and V7 are diatonic in minor keys). */
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10, 11];

/**
 * How typical chord (root, quality) is in `key`, from its notes: 1 if every chord tone is in the
 * key's scale, 0.4 with exactly one outside (secondary dominants such as D7 in C, borrowed iv/bVII
 * in rock and blues), 0 otherwise.
 */
export function diatonicWeight(root: number, quality: StateQuality, key: Key): number {
  const scale = key.minor ? MINOR_SCALE : MAJOR_SCALE;
  let outside = 0;
  for (const iv of INTERVALS[quality]) if (!scale.includes((root + iv - key.tonic + 24) % 12)) outside++;
  return outside === 0 ? 1 : outside === 1 ? 0.4 : 0;
}

export interface DecodeInput {
  /** n x 12 treble chroma (C = 0). */
  treble: Float32Array;
  /** n x 12 bass chroma (C = 0). */
  bass: Float32Array;
  /** 1 = silent frame (forced "N"). */
  silent: Uint8Array;
  /** Frame durations in SONG seconds. */
  durations: Float32Array;
  /**
   * Optional tonal salience per frame: chroma energy relative to the song's typical (median)
   * chroma energy. Frames with little tonal energy (drum-only intros, breaks) lean towards "N".
   */
  salience?: Float32Array;
}

export interface DecodeResult {
  labels: string[];
  /** Per-frame posterior-like confidence of the chosen label (softmax of the scores), 0..1. */
  confidence: Float32Array;
}

/** Emission log-likelihoods (n x S). */
export function emissionScores(input: DecodeInput, states: readonly ModelState[], o: ChordModelOptions, key: Key | null = null): Float32Array {
  const n = input.durations.length;
  const S = states.length;
  const templates = states.map((s) => (s.root < 0 ? null : chordTemplate(s.root, s.quality!, o.harmonicDecay)));
  const bassW = states.map((s) => (s.root < 0 ? null : bassProfile(s.root, s.quality!, o)));
  const qPrior = states.map(
    (s) =>
      -qualityPenalty(s.quality, o) +
      (key && s.root >= 0 ? o.keyEmission * key.strength * diatonicWeight(s.root, s.quality!, key) : 0),
  );
  const out = new Float32Array(n * S);
  const t = new Float32Array(12);
  const q = new Float32Array(12);
  for (let f = 0; f < n; f++) {
    const row = f * S;
    if (input.silent[f]) {
      out[row] = 0;
      for (let s = 1; s < S; s++) out[row + s] = -50;
      continue;
    }
    let tn = 0;
    let bs = 0;
    for (let i = 0; i < 12; i++) {
      t[i] = input.treble[f * 12 + i];
      tn += t[i] * t[i];
      q[i] = input.bass[f * 12 + i];
      bs += q[i];
    }
    tn = Math.sqrt(tn);
    if (tn > 0) for (let i = 0; i < 12; i++) t[i] /= tn;
    if (bs > 0) for (let i = 0; i < 12; i++) q[i] /= bs;
    let nScore = o.noChordScore;
    if (input.salience && o.lowSalience > 0) {
      const x = input.salience[f] / o.lowSalience;
      nScore += o.lowSalienceBonus * Math.min(1, Math.max(0, 2 - x));
    }
    out[row] = o.sharpness * nScore;
    let mean = 0;
    for (let s = 1; s < S; s++) {
      const T = templates[s]!;
      const B = bassW[s]!;
      let cos = 0;
      let bsc = 0;
      for (let i = 0; i < 12; i++) {
        cos += t[i] * T[i];
        bsc += q[i] * B[i];
      }
      out[row + s] = o.sharpness * (cos + o.bassWeight * bsc + qPrior[s]);
      mean += out[row + s];
    }
    if (o.weakSalience > 0 && input.salience && input.salience[f] < o.weakSalience && S > 1) {
      // Weak frame: shrink the chord scores towards their mean (N keeps its own score).
      const g = Math.max(0, input.salience[f] / o.weakSalience);
      mean /= S - 1;
      for (let s = 1; s < S; s++) out[row + s] = mean + g * (out[row + s] - mean);
    }
  }
  return out;
}

/**
 * Emission log-likelihoods WITHOUT any key prior, for external decoders (e.g. aligning a pasted
 * chord sheet with a constrained Viterbi): `logLik[f * vocab.length + s]` for frame f and label s.
 * `vocab[0]` is "N".
 */
export function emissionLogLik(input: DecodeInput, options: Partial<ChordModelOptions> = {}): { vocab: string[]; logLik: Float32Array } {
  const o = { ...DEFAULT_CHORD_MODEL, ...options };
  const states = chordStates(o.vocabulary);
  return { vocab: states.map((s) => s.label), logLik: emissionScores(input, states, o, null) };
}

/** Decode a chord label per frame. */
export function decodeChords(input: DecodeInput, key: Key | null, options: Partial<ChordModelOptions> = {}): DecodeResult {
  const o = { ...DEFAULT_CHORD_MODEL, ...options };
  const states = modelStates(o);
  const S = states.length;
  const n = input.durations.length;
  const em = emissionScores(input, states, o, key);

  // Per-frame confidence = softmax probability of each state.
  const conf = (f: number, s: number) => {
    const row = f * S;
    let mx = -Infinity;
    for (let k = 0; k < S; k++) mx = Math.max(mx, em[row + k]);
    let z = 0;
    for (let k = 0; k < S; k++) z += Math.exp(em[row + k] - mx);
    return Math.exp(em[row + s] - mx) / z;
  };

  const path = new Int32Array(n);
  if (!o.viterbi || n === 0) {
    for (let f = 0; f < n; f++) {
      let best = 0;
      for (let s = 1; s < S; s++) if (em[f * S + s] > em[f * S + best]) best = s;
      path[f] = best;
    }
  } else {
    // Log prior of moving INTO each state (key prior), normalised over states.
    const into = new Float64Array(S);
    let z = 0;
    for (let s = 0; s < S; s++) {
      const st = states[s];
      const w = st.root < 0 || !key ? 0 : o.keyPrior * key.strength * diatonicWeight(st.root, st.quality!, key);
      into[s] = w;
      z += Math.exp(w);
    }
    const logZ = Math.log(z);
    for (let s = 0; s < S; s++) into[s] -= logZ;
    // Best predecessor for a change: the best state overall (except staying), computed per frame.
    let delta = new Float64Array(S);
    let next = new Float64Array(S);
    const back = new Int32Array(n * S);
    for (let s = 0; s < S; s++) delta[s] = into[s] + em[s];
    for (let f = 1; f < n; f++) {
      const dt = Math.max(1e-3, input.durations[f - 1]);
      const pStay = Math.exp(-dt / o.meanChordSeconds);
      const logStay = Math.log(pStay);
      const logChange = Math.log(1 - pStay);
      // Top-2 of delta so "change from the best other state" is O(1) per target.
      let b1 = 0;
      let b2 = -1;
      for (let s = 1; s < S; s++) {
        if (delta[s] > delta[b1]) {
          b2 = b1;
          b1 = s;
        } else if (b2 < 0 || delta[s] > delta[b2]) b2 = s;
      }
      const row = f * S;
      for (let s = 0; s < S; s++) {
        const stay = delta[s] + logStay;
        const from = b1 !== s ? b1 : b2;
        const change = delta[from] + logChange + into[s];
        if (stay >= change) {
          next[s] = stay + em[row + s];
          back[row + s] = s;
        } else {
          next[s] = change + em[row + s];
          back[row + s] = from;
        }
      }
      [delta, next] = [next, delta];
    }
    let best = 0;
    for (let s = 1; s < S; s++) if (delta[s] > delta[best]) best = s;
    for (let f = n - 1; f >= 0; f--) {
      path[f] = best;
      best = back[f * S + best];
    }
  }

  const labels: string[] = new Array(n);
  const confidence = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    labels[f] = states[path[f]].label;
    confidence[f] = conf(f, path[f]);
  }
  if (o.thirdlessMajor > 0) relabelThirdless(input, states, path, labels, o.thirdlessMajor);
  return { labels, confidence };
}

/** Major label for a minor state: "Am" -> "A", "Am7" -> "A7". */
function majorOf(st: ModelState): string {
  return NOTE_NAMES_SHARP[st.root] + (st.quality === 'm7' ? '7' : '');
}

/**
 * Third-less minor runs -> major (see `ChordModelOptions.thirdlessMajor`). The run's evidence is the
 * mean of its non-silent frames' L2-normalised treble chroma.
 */
function relabelThirdless(input: DecodeInput, states: readonly ModelState[], path: Int32Array, labels: string[], ratio: number): void {
  const n = path.length;
  const m = new Float64Array(12);
  for (let a = 0; a < n; ) {
    let b = a + 1;
    while (b < n && path[b] === path[a]) b++;
    const st = states[path[a]];
    if (st.quality === 'm' || st.quality === 'm7') {
      m.fill(0);
      let frames = 0;
      for (let f = a; f < b; f++) {
        if (input.silent[f]) continue;
        let tn = 0;
        for (let i = 0; i < 12; i++) tn += input.treble[f * 12 + i] ** 2;
        tn = Math.sqrt(tn);
        if (!(tn > 0)) continue;
        for (let i = 0; i < 12; i++) m[i] += input.treble[f * 12 + i] / tn;
        frames++;
      }
      const r = st.root;
      const anchor = Math.max(m[r], m[(r + 7) % 12]);
      const third = Math.max(m[(r + 3) % 12], m[(r + 4) % 12]);
      if (frames > 0 && anchor > 0 && third < ratio * anchor) {
        const label = majorOf(st);
        for (let f = a; f < b; f++) labels[f] = label;
      }
    }
    a = b;
  }
}

/* ---------------------------------------- key ------------------------------------------- */

/** Krumhansl-Kessler key profiles (C = 0). */
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a: ArrayLike<number>, b: ArrayLike<number>, rot: number): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[(i + rot) % 12];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[(i + rot) % 12] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/**
 * Key from a 12-bin pitch-class profile (C = 0) by correlation with Krumhansl-Kessler profiles.
 * Strength = clamp((best - second best) * 5 + best, 0, 1)-ish; null for a flat/empty profile.
 */
export function keyFromProfile(profile: ArrayLike<number>): Key | null {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += profile[i];
  if (!(sum > 0)) return null;
  const scores: Array<{ tonic: number; minor: boolean; r: number }> = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    scores.push({ tonic, minor: false, r: pearson(profile, KK_MAJOR, tonic) });
    scores.push({ tonic, minor: true, r: pearson(profile, KK_MINOR, tonic) });
  }
  scores.sort((x, y) => y.r - x.r);
  const best = scores[0];
  if (!(best.r > 0.2)) return null;
  const strength = Math.max(0, Math.min(1, best.r));
  return { tonic: best.tonic, minor: best.minor, strength };
}

/**
 * Key from a decoded chord sequence: the key in which the most chord time is diatonic
 * (`diatonicWeight`), plus a bonus for time spent on its tonic (I / i) and dominant (V) chords, which
 * separates a key from its neighbours on the circle of fifths (C vs G share six notes). A pitch-class
 * profile, if given, breaks ties. Strength = share of chord time diatonic to the winner, so a very
 * chromatic song gets a weak prior. Null when there are no chords.
 */
export function keyFromChords(labels: readonly string[], durations: ArrayLike<number>, profile?: ArrayLike<number>): Key | null {
  const byLabel = new Map<string, { root: number; quality: Quality; dur: number }>();
  let total = 0;
  for (let i = 0; i < labels.length; i++) {
    const m = /^([A-G]#?)(maj7|m7|m|7)?$/.exec(labels[i]);
    if (!m) continue;
    const root = NOTE_NAMES_SHARP.indexOf(m[1] as (typeof NOTE_NAMES_SHARP)[number]);
    const quality = (m[2] ?? '') as Quality;
    const e = byLabel.get(labels[i]) ?? { root, quality, dur: 0 };
    e.dur += durations[i];
    byLabel.set(labels[i], e);
    total += durations[i];
  }
  if (!(total > 0)) return null;
  let best: Key | null = null;
  let bestScore = -Infinity;
  let bestFit = 0;
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const minor of [false, true]) {
      const key: Key = { tonic, minor, strength: 1 };
      let fit = 0;
      let centre = 0;
      for (const { root, quality, dur } of byLabel.values()) {
        fit += dur * diatonicWeight(root, quality, key);
        const isMinor = quality === 'm' || quality === 'm7';
        if (root === tonic && isMinor === minor) centre += dur;
        else if (root === (tonic + 7) % 12 && !isMinor) centre += 0.5 * dur;
      }
      fit /= total;
      centre /= total;
      const tie = profile ? 0.02 * pearson(profile, minor ? KK_MINOR : KK_MAJOR, tonic) : 0;
      const score = fit + 0.3 * centre + tie;
      if (score > bestScore) {
        bestScore = score;
        bestFit = fit;
        best = key;
      }
    }
  }
  if (!best) return null;
  best.strength = Math.max(0, Math.min(1, bestFit));
  return best;
}

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Parse essentia's key name ("C", "Bb", "F#") to a pitch class. */
export function keyNameToPc(name: string): number | null {
  const m = /^([A-G])([#b]?)/.exec(name);
  if (!m) return null;
  return (LETTER[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
}
