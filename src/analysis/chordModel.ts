/**
 * Chord vocabulary, chroma templates, key prior and Viterbi (HMM) decoding over beat-synchronous
 * chroma frames. Pure functions (no WASM); the analyser feeds it frames from chroma.ts + beatSync.ts.
 *
 * Model (Chordino-like):
 *  - States: "N" + 12 roots x {maj, min, 7, maj7, m7} (or maj/min only).
 *  - Emission score of chord c on frame f:
 *        s(c, f) = cos(treble_f, T_c) + bassWeight * bass(c, f) + qualityPrior(c)
 *    T_c = chord-note template where every note also contributes its first partials with geometric
 *    decay (`harmonicDecay`), so residual harmonics in the chroma don't pull towards the wrong chord;
 *    bass(c, f) = share of the bass chroma on the chord's root, with partial credit for the 3rd/5th
 *    (inversions such as F/A still resolve to F) and the 7th; qualityPrior slightly penalises 7th
 *    chords so a passing melody note doesn't turn every triad into a 7th.
 *    log p(f | c) = sharpness * s(c, f). "N" scores a constant; silent frames force "N".
 *  - Transitions: stay with probability exp(-dt / meanChordSeconds) for a frame lasting dt song
 *    seconds (strong self-transition => no chord flicker, short chords cost two transitions). A
 *    change goes to chord j with probability proportional to exp(keyPrior * diatonic(j, key)):
 *    diatonic chords of the estimated key (and common borrowed chords) are favoured, never forced.
 *  - Viterbi gives the jointly most likely label sequence.
 */

export type Quality = '' | 'm' | '7' | 'maj7' | 'm7';
export const SEVENTH_QUALITIES: readonly Quality[] = ['', 'm', '7', 'maj7', 'm7'];
export const TRIAD_QUALITIES: readonly Quality[] = ['', 'm'];

export const NOTE_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

const INTERVALS: Record<Quality, number[]> = {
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
  /** Decode with Viterbi (else frame-wise argmax). */
  viterbi: boolean;
}

export const DEFAULT_CHORD_MODEL: ChordModelOptions = {
  vocabulary: 'sevenths',
  harmonicDecay: 0.2,
  bassWeight: 0.5,
  sharpness: 14,
  seventhPenalty: 0.06,
  keyPrior: 1,
  meanChordSeconds: 2.5,
  noChordScore: 0.35,
  viterbi: true,
};

export function chordStates(vocabulary: ChordModelOptions['vocabulary']): ChordState[] {
  const qs = vocabulary === 'majmin' ? TRIAD_QUALITIES : SEVENTH_QUALITIES;
  const out: ChordState[] = [{ label: 'N', root: -1, quality: null }];
  for (const q of qs) for (let r = 0; r < 12; r++) out.push({ label: NOTE_NAMES_SHARP[r] + q, root: r, quality: q });
  return out;
}

/** 12-bin template (C = 0), unit L2 norm. */
export function chordTemplate(root: number, quality: Quality, harmonicDecay: number): Float32Array {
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
function bassProfile(root: number, quality: Quality): Float32Array {
  const w = new Float32Array(12);
  const iv = INTERVALS[quality];
  w[(root + iv[1]) % 12] = 0.35; // third
  w[(root + 7) % 12] = 0.35; // fifth
  if (iv.length > 3) w[(root + iv[3]) % 12] = 0.2; // seventh
  w[root] = 1;
  return w;
}

/**
 * How typical chord (root, quality) is in `key`: 1 diatonic, 0.5 common borrowed / secondary
 * dominant, 0 otherwise.
 */
export function diatonicWeight(root: number, quality: Quality, key: Key): number {
  const d = (root - key.tonic + 12) % 12;
  const triad = quality === '' || quality === '7' || quality === 'maj7' ? 'maj' : 'min';
  const table: Record<number, Array<[string, Quality[], number]>> = key.minor
    ? {
        0: [['min', ['m', 'm7'], 1]],
        2: [['maj', ['7'], 0.5]],
        3: [['maj', ['', 'maj7'], 1]],
        5: [['min', ['m', 'm7'], 1], ['maj', ['', '7'], 0.5]],
        7: [['maj', ['', '7'], 1], ['min', ['m', 'm7'], 0.5]],
        8: [['maj', ['', 'maj7'], 1]],
        10: [['maj', ['', '7'], 1]],
      }
    : {
        0: [['maj', ['', 'maj7'], 1], ['maj', ['7'], 0.5]],
        2: [['min', ['m', 'm7'], 1], ['maj', ['', '7'], 0.5]],
        4: [['min', ['m', 'm7'], 1], ['maj', ['', '7'], 0.5]],
        5: [['maj', ['', 'maj7'], 1], ['min', ['m'], 0.5], ['maj', ['7'], 0.5]],
        7: [['maj', ['', '7'], 1]],
        9: [['min', ['m', 'm7'], 1], ['maj', ['', '7'], 0.5]],
        10: [['maj', ['', '7'], 0.5]],
        3: [['maj', [''], 0.5]],
        8: [['maj', [''], 0.5]],
      };
  let best = 0;
  for (const [tr, qs, w] of table[d] ?? []) {
    if (tr === triad && qs.includes(quality)) best = Math.max(best, w);
    else if (tr === triad) best = Math.max(best, w * 0.5);
  }
  return best;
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
}

export interface DecodeResult {
  labels: string[];
  /** Per-frame posterior-like confidence of the chosen label (softmax of the scores), 0..1. */
  confidence: Float32Array;
}

/** Emission log-likelihoods (n x S). */
export function emissionScores(input: DecodeInput, states: ChordState[], o: ChordModelOptions): Float32Array {
  const n = input.durations.length;
  const S = states.length;
  const templates = states.map((s) => (s.root < 0 ? null : chordTemplate(s.root, s.quality!, o.harmonicDecay)));
  const bassW = states.map((s) => (s.root < 0 ? null : bassProfile(s.root, s.quality!)));
  const qPrior = states.map((s) => (s.quality === '7' || s.quality === 'maj7' || s.quality === 'm7' ? -o.seventhPenalty : 0));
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
    out[row] = o.sharpness * o.noChordScore;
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
    }
  }
  return out;
}

/** Decode a chord label per frame. */
export function decodeChords(input: DecodeInput, key: Key | null, options: Partial<ChordModelOptions> = {}): DecodeResult {
  const o = { ...DEFAULT_CHORD_MODEL, ...options };
  const states = chordStates(o.vocabulary);
  const S = states.length;
  const n = input.durations.length;
  const em = emissionScores(input, states, o);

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
  return { labels, confidence };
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

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Parse essentia's key name ("C", "Bb", "F#") to a pitch class. */
export function keyNameToPc(name: string): number | null {
  const m = /^([A-G])([#b]?)/.exec(name);
  if (!m) return null;
  return (LETTER[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
}
