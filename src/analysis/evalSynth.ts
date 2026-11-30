/**
 * Test/eval-only: REALISTIC synthetic full-band songs with ground-truth chord labels. No audio
 * files are used or committed; everything is generated from a seed.
 *
 * A song = drums-only count-in bar (truth "N"), then a chord progression repeated a few times.
 * Every part is written the way a band would play it, so the analyser has to cope with the same
 * things it meets on a commercial recording:
 *  - keys (piano, inharmonic partials, hammer noise): voice-led inversions, added 9ths, sus4
 *    suspensions resolving to the 3rd, pushes (next chord anticipated by an 8th), left-hand octaves;
 *    style-specific rhythm (quarter stabs, driving 8ths, arpeggios, shuffle comping);
 *  - guitar (rock): strummed barre-style voicings, down/up 8ths, bright decaying partials;
 *  - bass: root on the chord's first beat (or the slash bass), fifths/octaves elsewhere, chromatic
 *    and diatonic approach notes into the next chord, boogie line (root-3-5-6-b7) for the blues;
 *  - drums: kick (pitch-swept sine + click), snare (noise + tone), 8th-note hi-hats (noise), crashes;
 *  - lead vocal: formant-shaped harmonic tone with vibrato, portamento and intonation scatter;
 *    chord tones on strong beats but appoggiaturas / passing tones (non-chord tones) elsewhere;
 *  - Schroeder room reverb on the mix, a little noise floor;
 *  - global detuning (e.g. -35 / +20 cents: the band is not tuned to A440).
 *
 * `EVAL_SUITE` lists the songs + variants used by `scripts/eval-chords.mjs` and the accuracy test.
 */
import { midiToHz, rng } from './testSynth';
import type { LabeledSegment } from './evalMetrics';
import type { AnalyzeOptions } from './essentiaAnalyzer';

export type Style = 'pop' | 'pianoRock' | 'ballad' | 'blues' | 'rock';

export interface EvalSongSpec {
  id: string;
  /** One pass of the progression: [label, beats]. Labels use app naming + optional "/bass". */
  progression: ReadonlyArray<readonly [string, number]>;
  /** Key for the melody scale. */
  key: { tonic: number; minor: boolean };
  bpm: number;
  repeats: number;
  style: Style;
}

export interface EvalVariant {
  detuneCents: number;
  seed: number;
  /** Multiplies the song's bpm. Default 1. */
  tempoFactor?: number;
  /**
   * 'dense' = a harder, more commercial-sounding mix: louder lead vocal plus a backing-vocal
   * harmony line, louder drums, quieter bass, more reverb, distorted guitar and a saturated master
   * bus (intermodulation products). Default 'clean'.
   */
  mix?: 'clean' | 'dense';
}

export interface EvalCase {
  id: string;
  spec: EvalSongSpec;
  variant: EvalVariant;
}

export interface RenderedSong {
  samples: Float32Array;
  sampleRate: number;
  /** Ground truth, labels as in the spec ("F/A", "C7", ...); the count-in is "N". */
  truth: LabeledSegment[];
  duration: number;
  bpm: number;
}

/* ------------------------------------------------------------------------------------------ */
/* Chords                                                                                      */
/* ------------------------------------------------------------------------------------------ */

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const QUALITY: Record<string, number[]> = {
  '': [0, 4, 7],
  m: [0, 3, 7],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
};

interface SynthChord {
  root: number;
  intervals: number[];
  /** Bass pitch class (root unless a slash chord). */
  bass: number;
  minor: boolean;
}

function pcOf(name: string): number {
  let p = PC[name[0]];
  if (name[1] === '#') p += 1;
  else if (name[1] === 'b') p -= 1;
  return (p + 12) % 12;
}

export function parseSynthChord(label: string): SynthChord {
  const m = /^([A-G][#b]?)(maj7|m7|m|7)?(?:\/([A-G][#b]?))?$/.exec(label);
  if (!m) throw new Error(`evalSynth: unsupported chord ${label}`);
  const root = pcOf(m[1]);
  const q = m[2] ?? '';
  return { root, intervals: QUALITY[q], bass: m[3] ? pcOf(m[3]) : root, minor: q === 'm' || q === 'm7' };
}

/* ------------------------------------------------------------------------------------------ */
/* Instruments                                                                                 */
/* ------------------------------------------------------------------------------------------ */

interface ToneOpts {
  /** Number of partials (capped below Nyquist). */
  partials: number;
  amp: (k: number) => number;
  /** Decay time constant (s) of partial k. */
  tau: (k: number) => number;
  /** Inharmonicity coefficient B (f_k = k f0 sqrt(1 + B k^2)). */
  inharm?: number;
  attack?: number;
  release?: number;
  gain: number;
}

/**
 * Add a decaying additive tone (recursive oscillators: cheap and exact in pitch).
 * Sounds from t0 for `dur` seconds, then releases linearly over `release` seconds.
 */
function addTone(buf: Float32Array, sr: number, t0: number, dur: number, f0: number, o: ToneOpts, rand: () => number): void {
  const i0 = Math.max(0, Math.round(t0 * sr));
  const nOn = Math.max(1, Math.round(dur * sr));
  const nRel = Math.max(1, Math.round((o.release ?? 0.05) * sr));
  const nAtt = Math.max(1, Math.round((o.attack ?? 0.003) * sr));
  const iEnd = Math.min(buf.length, i0 + nOn + nRel);
  const B = o.inharm ?? 0;
  for (let k = 1; k <= o.partials; k++) {
    const fk = k * f0 * Math.sqrt(1 + B * k * k);
    if (fk >= sr * 0.45) break;
    const w = (2 * Math.PI * fk) / sr;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const ph = rand() * 2 * Math.PI;
    let c = Math.cos(ph);
    let s = Math.sin(ph);
    let a = o.gain * o.amp(k);
    if (a < 1e-6) continue;
    const d = Math.exp(-1 / (o.tau(k) * sr));
    for (let i = i0; i < iEnd; i++) {
      const j = i - i0;
      let env = j < nAtt ? j / nAtt : 1;
      if (j >= nOn) env *= 1 - (j - nOn) / nRel;
      buf[i] += a * env * s;
      const nc = c * cw - s * sw;
      s = s * cw + c * sw;
      c = nc;
      a *= d;
    }
  }
}

function pianoNote(buf: Float32Array, sr: number, t0: number, dur: number, midi: number, vel: number, det: number, rand: () => number): void {
  const f0 = midiToHz(midi) * det;
  const low = midi < 48;
  addTone(buf, sr, t0, dur, f0, {
    partials: 14,
    amp: (k) => Math.pow(k, -1.15) * (k === 1 ? 1 : 0.8 + 0.3 * vel) * (low && k === 1 ? 0.6 : 1),
    tau: (k) => (midi < 60 ? 2.6 : 1.6) / (1 + 0.45 * (k - 1)),
    inharm: midi < 48 ? 0.0006 : 0.0003,
    attack: 0.002,
    release: 0.09,
    gain: 0.09 * vel,
  }, rand);
  // Hammer thump: short filtered noise burst.
  const i0 = Math.round(t0 * sr);
  const n = Math.round(0.012 * sr);
  let lp = 0;
  for (let j = 0; j < n && i0 + j < buf.length; j++) {
    lp += 0.25 * ((rand() * 2 - 1) - lp);
    buf[i0 + j] += 0.03 * vel * lp * (1 - j / n);
  }
}

function guitarNote(buf: Float32Array, sr: number, t0: number, dur: number, midi: number, vel: number, det: number, rand: () => number): void {
  addTone(buf, sr, t0, dur, midiToHz(midi) * det, {
    partials: 16,
    amp: (k) => Math.pow(k, -0.9) * Math.abs(Math.sin((k * Math.PI) / 4.3 + 0.3)),
    tau: (k) => 1.2 / (1 + 0.6 * (k - 1)),
    inharm: 0.00008,
    attack: 0.002,
    release: 0.04,
    gain: 0.05 * vel,
  }, rand);
}

function bassNote(buf: Float32Array, sr: number, t0: number, dur: number, midi: number, vel: number, det: number, rand: () => number): void {
  const amps = [1, 0.55, 0.35, 0.22, 0.14, 0.08, 0.05, 0.03];
  addTone(buf, sr, t0, dur, midiToHz(midi) * det, {
    partials: 8,
    amp: (k) => amps[k - 1],
    tau: (k) => 1.4 / (1 + 0.5 * (k - 1)),
    attack: 0.004,
    release: 0.03,
    gain: 0.2 * vel,
  }, rand);
}

function kick(buf: Float32Array, sr: number, t0: number, vel: number): void {
  const i0 = Math.round(t0 * sr);
  const n = Math.round(0.35 * sr);
  let ph = 0;
  for (let j = 0; j < n && i0 + j < buf.length; j++) {
    const t = j / sr;
    const f = 48 + 110 * Math.exp(-t / 0.025);
    ph += (2 * Math.PI * f) / sr;
    buf[i0 + j] += vel * (0.55 * Math.sin(ph) * Math.exp(-t / 0.16) + (j < 40 ? 0.15 * (1 - j / 40) : 0));
  }
}

function snare(buf: Float32Array, sr: number, t0: number, vel: number, rand: () => number): void {
  const i0 = Math.round(t0 * sr);
  const n = Math.round(0.25 * sr);
  let hp = 0;
  let prev = 0;
  for (let j = 0; j < n && i0 + j < buf.length; j++) {
    const t = j / sr;
    const w = rand() * 2 - 1;
    hp = 0.85 * (hp + w - prev);
    prev = w;
    buf[i0 + j] += vel * (0.28 * hp * Math.exp(-t / 0.09) + 0.2 * Math.sin(2 * Math.PI * 185 * t) * Math.exp(-t / 0.05));
  }
}

function hat(buf: Float32Array, sr: number, t0: number, vel: number, open: boolean, rand: () => number): void {
  const i0 = Math.round(t0 * sr);
  const tau = open ? 0.25 : 0.035;
  const n = Math.round(tau * 5 * sr);
  let prev = 0;
  for (let j = 0; j < n && i0 + j < buf.length; j++) {
    const w = rand() * 2 - 1;
    buf[i0 + j] += vel * 0.12 * (w - prev) * Math.exp(-j / sr / tau);
    prev = w;
  }
}

function crash(buf: Float32Array, sr: number, t0: number, vel: number, rand: () => number): void {
  const i0 = Math.round(t0 * sr);
  const n = Math.round(2.5 * sr);
  let prev = 0;
  for (let j = 0; j < n && i0 + j < buf.length; j++) {
    const w = rand() * 2 - 1;
    buf[i0 + j] += vel * 0.1 * (w - prev) * Math.exp(-j / sr / 0.8);
    prev = w;
  }
}

/** Formant gain of vowel /a/ at frequency f (sum of three resonances). */
function formantGain(f: number): number {
  const F = [
    [730, 90, 1],
    [1090, 110, 0.5],
    [2440, 160, 0.25],
  ];
  let g = 0.04;
  for (const [fc, bw, a] of F) g += a / (1 + ((f - fc) / bw) ** 2);
  return g;
}

interface VocalNote {
  t0: number;
  dur: number;
  midi: number;
}

function renderVocal(buf: Float32Array, sr: number, notes: VocalNote[], det: number, rand: () => number): void {
  let prevF = 0;
  for (const nt of notes) {
    const cents = (rand() * 2 - 1) * 12; // intonation scatter
    const f = midiToHz(nt.midi) * det * Math.pow(2, cents / 1200);
    const fStart = prevF > 0 && Math.abs(Math.log2(prevF / f)) < 0.6 ? prevF : f;
    prevF = f;
    const nH = Math.min(24, Math.floor(5000 / f));
    const gains = new Float32Array(nH + 1);
    for (let k = 1; k <= nH; k++) gains[k] = formantGain(k * f) / Math.sqrt(k);
    const i0 = Math.round(nt.t0 * sr);
    const n = Math.round(nt.dur * sr);
    const vibRate = 5.2 + rand() * 0.8;
    const vibDepth = 0.25 + rand() * 0.15; // semitones
    let ph = 0;
    for (let j = 0; j < n && i0 + j < buf.length; j++) {
      const t = j / sr;
      const glide = t < 0.05 ? fStart + (f - fStart) * (t / 0.05) : f;
      const vib = Math.min(1, Math.max(0, (t - 0.18) / 0.25)) * vibDepth * Math.sin(2 * Math.PI * vibRate * t);
      ph += (2 * Math.PI * glide * Math.pow(2, vib / 12)) / sr;
      const env = Math.min(1, t / 0.03) * Math.min(1, (n - j) / (0.04 * sr));
      let v = 0;
      for (let k = 1; k <= nH; k++) v += gains[k] * Math.sin(k * ph);
      buf[i0 + j] += 0.11 * env * v;
    }
  }
}

/** Schroeder reverb (4 damped combs + 2 allpasses), mixed in place. */
function reverb(x: Float32Array, sr: number, wet: number): void {
  const scale = sr / 44100;
  const combs = [1557, 1617, 1491, 1422].map((d) => Math.round(d * scale));
  const fb = 0.8;
  const damp = 0.3;
  const out = new Float32Array(x.length);
  for (const d of combs) {
    const line = new Float32Array(d);
    let idx = 0;
    let lp = 0;
    for (let i = 0; i < x.length; i++) {
      const y = line[idx];
      lp = y * (1 - damp) + lp * damp;
      line[idx] = x[i] + lp * fb;
      idx = idx + 1 === d ? 0 : idx + 1;
      out[i] += y * 0.25;
    }
  }
  for (const d of [225, 556].map((v) => Math.round(v * scale))) {
    const line = new Float32Array(d);
    let idx = 0;
    for (let i = 0; i < out.length; i++) {
      const b = line[idx];
      const y = -out[i] + b;
      line[idx] = out[i] + b * 0.5;
      idx = idx + 1 === d ? 0 : idx + 1;
      out[i] = y;
    }
  }
  for (let i = 0; i < x.length; i++) x[i] = x[i] * (1 - wet * 0.5) + out[i] * wet;
}

/* ------------------------------------------------------------------------------------------ */
/* Arrangement                                                                                 */
/* ------------------------------------------------------------------------------------------ */

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];

interface Span {
  chord: SynthChord;
  label: string;
  t0: number;
  t1: number;
  beat0: number;
  beats: number;
}

/** Nearest MIDI note with pitch class `pc` to `target`, within [lo, hi]. */
function nearestPc(pc: number, target: number, lo: number, hi: number): number {
  let best = -1;
  for (let m = lo; m <= hi; m++) if (((m % 12) + 12) % 12 === pc && (best < 0 || Math.abs(m - target) < Math.abs(best - target))) best = m;
  return best;
}

/** Right-hand voicing: chord tones (optionally + 9th / sus4) voice-led near `centre`. */
function rhVoicing(ch: SynthChord, centre: number, add9: boolean, sus4: boolean): number[] {
  let pcs = ch.intervals.map((i) => (ch.root + i) % 12);
  if (sus4) pcs = pcs.map((p) => (p === (ch.root + (ch.minor ? 3 : 4)) % 12 ? (ch.root + 5) % 12 : p));
  if (add9) pcs.push((ch.root + 2) % 12);
  // Close position starting from each chord tone; pick the one whose mean is nearest `centre`.
  let best: number[] = [];
  let bestD = Infinity;
  for (const startPc of pcs) {
    for (let base = 52; base <= 66; base++) {
      if (base % 12 !== startPc) continue;
      const notes = [base];
      for (const p of pcs) {
        if (p === startPc) continue;
        let n = base + ((p - startPc + 12) % 12);
        while (notes.includes(n)) n += 12;
        notes.push(n);
      }
      notes.sort((a, b) => a - b);
      const mean = notes.reduce((s, v) => s + v, 0) / notes.length;
      const d = Math.abs(mean - centre) + (notes[notes.length - 1] > 79 ? 10 : 0);
      if (d < bestD) {
        bestD = d;
        best = notes;
      }
    }
  }
  return best;
}

function guitarVoicing(ch: SynthChord): number[] {
  const pcs = ch.intervals.map((i) => (ch.root + i) % 12);
  const notes = [nearestPc(ch.bass, 45, 40, 51)];
  let cur = notes[0];
  // Stack chord tones upward, at least 3 semitones apart, up to 6 strings below ~E5.
  while (notes.length < 6) {
    let next = -1;
    for (let m = cur + 3; m <= cur + 9; m++) if (pcs.includes(m % 12)) { next = m; break; }
    if (next < 0 || next > 69) break;
    notes.push(next);
    cur = next;
  }
  return notes;
}

/** Render one evaluation case. Deterministic for a given case. */
export function renderEvalCase(c: EvalCase, sampleRate = 44100): RenderedSong {
  const { spec, variant } = c;
  const sr = sampleRate;
  const rand = rng(variant.seed * 7919 + 13);
  const bpm = spec.bpm * (variant.tempoFactor ?? 1);
  const beat = 60 / bpm;
  const det = Math.pow(2, variant.detuneCents / 1200);
  const lead = 0.3; // seconds of silence before the count-in
  const countInBeats = 4;

  // Timeline.
  const spans: Span[] = [];
  let b = countInBeats;
  for (let r = 0; r < spec.repeats; r++) {
    for (const [label, beats] of spec.progression) {
      spans.push({ chord: parseSynthChord(label), label, t0: lead + b * beat, t1: lead + (b + beats) * beat, beat0: b, beats });
      b += beats;
    }
  }
  const totalBeats = b + 2; // final chord rings into a short tail
  const duration = lead + totalBeats * beat;
  spans[spans.length - 1].t1 = duration;
  const n = Math.round(duration * sr);

  const keys = new Float32Array(n);
  const gtr = new Float32Array(n);
  const bass = new Float32Array(n);
  const drums = new Float32Array(n);
  const vox = new Float32Array(n);

  /* Drums */
  for (let k = 0; k < totalBeats; k++) {
    const t = lead + k * beat;
    const pos = k % 4;
    const bar = Math.floor(k / 4);
    if (k < countInBeats) {
      hat(drums, sr, t, 0.8, false, rand);
      hat(drums, sr, t + beat / 2, 0.5, false, rand);
      if (pos === 3) snare(drums, sr, t + beat / 2, 0.4, rand);
      continue;
    }
    if (pos === 0 && (bar - 1) % 4 === 0) crash(drums, sr, t, 0.8, rand);
    if (pos === 0 || pos === 2) kick(drums, sr, t, 1);
    if (pos === 1 && rand() < 0.3) kick(drums, sr, t + beat / 2, 0.7);
    if (pos === 1 || pos === 3) snare(drums, sr, t, 1, rand);
    const shuffle = spec.style === 'blues' ? (2 / 3) * beat : beat / 2;
    hat(drums, sr, t, 0.9, false, rand);
    hat(drums, sr, t + shuffle, 0.6, spec.style === 'rock' && pos === 3 && rand() < 0.5, rand);
  }

  /* Keys + guitar */
  let centre = 64;
  spans.forEach((sp, si) => {
    const ch = sp.chord;
    const next = spans[si + 1];
    const push = next && spec.style !== 'ballad' && rand() < 0.2; // anticipate next chord by an 8th
    const pushT = sp.t1 - beat / 2;
    const add9 = rand() < (spec.style === 'ballad' ? 0.5 : 0.25) && ch.intervals.length === 3;
    const sus = rand() < 0.15 && ch.intervals.length === 3 && sp.beats >= 4;
    const voicing = rhVoicing(ch, centre, add9, false);
    const susVoicing = sus ? rhVoicing(ch, centre, false, true) : voicing;
    centre = 0.7 * centre + 0.3 * (voicing.reduce((s, v) => s + v, 0) / voicing.length);
    const nextVoicing = push ? rhVoicing(next.chord, centre, false, false) : voicing;
    const vAt = (t: number) => (push && t >= pushT - 1e-6 ? nextVoicing : sus && t < sp.t0 + 2 * beat ? susVoicing : voicing);
    const end = (t: number) => (push && t < pushT - 1e-6 ? Math.min(sp.t1, pushT) : sp.t1);

    if (spec.style === 'pop' || spec.style === 'blues') {
      const sub = spec.style === 'blues' ? [0, 1, 1 + 2 / 3, 3] : [0, 1, 2, 3, 3.5];
      for (let k = 0; k < sp.beats; k += 4) {
        for (const s of sub) {
          const t = sp.t0 + (k + s) * beat;
          if (t >= sp.t1 - 1e-6) continue;
          const len = Math.min(spec.style === 'blues' ? beat * 0.45 : beat * 0.9, end(t) - t);
          const vel = (s === 1 || s === 3 ? 0.9 : 0.7) + rand() * 0.15;
          for (const m of vAt(t)) pianoNote(keys, sr, t, len, m, vel, det, rand);
        }
      }
    } else if (spec.style === 'pianoRock') {
      for (let k = 0; k < sp.beats * 2; k++) {
        const t = sp.t0 + (k * beat) / 2;
        const vel = (k % 4 === 2 ? 0.95 : k % 2 === 0 ? 0.75 : 0.6) + rand() * 0.1;
        for (const m of vAt(t)) pianoNote(keys, sr, t, Math.min(beat * 0.45, end(t) - t), m, vel, det, rand);
        if (k % 2 === 0) {
          const pcBass = push && t >= pushT - 1e-6 ? next.chord.bass : ch.bass;
          const lo = nearestPc(pcBass, 38, 31, 43);
          pianoNote(keys, sr, t, beat * 0.9, lo, 0.6, det, rand);
          pianoNote(keys, sr, t, beat * 0.9, lo + 12, 0.5, det, rand);
        }
      }
    } else if (spec.style === 'ballad') {
      const arp = [nearestPc(ch.bass, 43, 36, 47), ...voicing];
      const order = [0, 1, 2, 3, 2, 1, 3, 2].map((i) => Math.min(i, arp.length - 1));
      for (let k = 0; k < sp.beats * 2; k++) {
        const t = sp.t0 + (k * beat) / 2;
        // Sustain pedal: every note rings to the end of the chord.
        pianoNote(keys, sr, t, sp.t1 - t, arp[order[k % order.length]], 0.65 + rand() * 0.2, det, rand);
      }
    } else if (spec.style === 'rock') {
      const gv = guitarVoicing(ch);
      const gvNext = push ? guitarVoicing(next.chord) : gv;
      for (let k = 0; k < sp.beats * 2; k++) {
        const t = sp.t0 + (k * beat) / 2;
        const v = push && t >= pushT - 1e-6 ? gvNext : gv;
        const down = k % 2 === 0;
        const strings = down ? v : [...v].reverse().slice(0, 4);
        strings.forEach((m, i) => guitarNote(gtr, sr, t + i * 0.008, Math.min(beat * 0.5, end(t) - t), m, down ? 0.9 : 0.6, det, rand));
      }
      // Quiet piano pad, whole chord held.
      for (const m of voicing) pianoNote(keys, sr, sp.t0, sp.t1 - sp.t0, m, 0.35, det, rand);
    }
  });

  /* Bass */
  let prevBass = 36;
  spans.forEach((sp, si) => {
    const ch = sp.chord;
    const next = spans[si + 1];
    const grid = spec.style === 'pop' || spec.style === 'rock' || spec.style === 'pianoRock' ? 0.5 : 1;
    const steps = Math.round(sp.beats / grid);
    const rootM = nearestPc(ch.bass, prevBass, 28, 45);
    const trueRoot = nearestPc(ch.root, rootM, rootM - 6, rootM + 6);
    prevBass = rootM;
    const boogie = [0, 4, 7, 9, 10, 9, 7, 4];
    for (let k = 0; k < steps; k++) {
      const t = sp.t0 + k * grid * beat;
      let m = rootM;
      const last = k === steps - 1;
      if (spec.style === 'blues') {
        m = trueRoot + boogie[k % 8];
      } else if (k > 0) {
        const r = rand();
        if (spec.style === 'ballad') m = r < 0.4 ? trueRoot + 7 : r < 0.6 ? trueRoot + 12 : rootM;
        else m = r < 0.7 ? rootM : r < 0.85 ? rootM + 12 : trueRoot + 7;
      }
      if (last && next && k > 0 && rand() < 0.5) {
        // Approach note into the next chord: chromatic or a scale step away.
        const target = nearestPc(next.chord.bass, m, 28, 47);
        m = target + (rand() < 0.5 ? -1 : 1) * (rand() < 0.5 ? 1 : 2);
      }
      bassNote(bass, sr, t, grid * beat * 0.92, m, k === 0 ? 1 : 0.8, det, rand);
    }
  });

  /* Lead vocal */
  const scale = (spec.key.minor ? MINOR_SCALE : MAJOR_SCALE).map((s) => (s + spec.key.tonic) % 12);
  const inScale = (m: number) => scale.includes(((m % 12) + 12) % 12);
  const stepScale = (m: number, dir: number) => {
    let x = m + dir;
    while (!inScale(x)) x += dir;
    return x;
  };
  const patterns = [
    [1, 0, 1, 1, 0, 1, 1, 0],
    [1, 1, 1, 0, 1, 0, 0, 0],
    [0, 1, 1, 1, 1, 0, 1, 0],
    [1, 0, 0, 1, 1, 1, 1, 0],
    [1, 0, 1, 0, 1, 0, 0, 0],
  ];
  const notes: VocalNote[] = [];
  let pitch = nearestPc(spec.key.tonic, 66, 60, 72);
  const firstBar = countInBeats / 4;
  const lastBar = Math.floor(totalBeats / 4) - 1;
  for (let bar = firstBar; bar < lastBar; bar++) {
    if ((bar - firstBar) % 4 === 3) continue; // breath
    const pat = patterns[Math.floor(rand() * patterns.length)];
    const onsets: number[] = [];
    pat.forEach((v, i) => v && onsets.push(i));
    onsets.forEach((o, idx) => {
      const beatPos = bar * 4 + o / 2;
      const t = lead + beatPos * beat;
      const span = spans.find((s) => t >= s.t0 && t < s.t1);
      if (!span) return;
      const tones = span.chord.intervals.map((i) => (span.chord.root + i) % 12);
      const strong = o % 2 === 0;
      if (strong && rand() < 0.72) {
        // Chord tone near the current pitch.
        let best = pitch;
        let bd = Infinity;
        for (let m = 57; m <= 74; m++) if (tones.includes(m % 12) && Math.abs(m - pitch) < bd && m !== pitch) { bd = Math.abs(m - pitch); best = m; }
        pitch = best;
      } else {
        // Step (passing / neighbour / appoggiatura): may well be a non-chord tone.
        pitch = stepScale(pitch, rand() < 0.5 ? -1 : 1);
        if (pitch < 57) pitch = stepScale(pitch, 1);
        if (pitch > 74) pitch = stepScale(pitch, -1);
      }
      const nextOnset = idx + 1 < onsets.length ? onsets[idx + 1] : 8;
      const dur = ((nextOnset - o) / 2) * beat * 0.95;
      notes.push({ t0: t, dur, midi: pitch });
    });
  }
  renderVocal(vox, sr, notes, det, rand);
  const dense = variant.mix === 'dense';
  if (dense) {
    // Backing vocal: a diatonic third above the lead (often a non-chord tone), every other bar.
    const harmony = notes
      .filter((nt) => Math.floor((nt.t0 - lead) / beat / 4) % 2 === 1)
      .map((nt) => ({ ...nt, midi: stepScale(stepScale(nt.midi, 1), 1) }));
    const bv = new Float32Array(n);
    renderVocal(bv, sr, harmony, det, rand);
    for (let i = 0; i < n; i++) vox[i] += 0.55 * bv[i];
    // Overdriven guitar.
    for (let i = 0; i < n; i++) gtr[i] = 0.35 * Math.tanh(6 * gtr[i]);
  }

  /* Mix */
  const mix = new Float32Array(n);
  const level = dense
    ? { keys: spec.style === 'rock' ? 0.5 : 0.9, gtr: 1.0, bass: 0.55, drums: 1.15, vox: 1.6 }
    : { keys: spec.style === 'rock' ? 0.6 : 1.0, gtr: 1.0, bass: 0.9, drums: 0.8, vox: 1.0 };
  for (let i = 0; i < n; i++) {
    mix[i] = level.keys * keys[i] + level.gtr * gtr[i] + level.bass * bass[i] + level.drums * drums[i] + level.vox * vox[i];
  }
  reverb(mix, sr, dense ? 0.4 : 0.25);
  if (dense) {
    // Master-bus saturation ("loud" mastering).
    let pk = 0;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(mix[i]));
    const drive = pk > 0 ? 2.5 / pk : 1;
    for (let i = 0; i < n; i++) mix[i] = Math.tanh(drive * mix[i]);
  }
  let peak = 0;
  for (let i = 0; i < n; i++) {
    mix[i] += 0.002 * (rand() * 2 - 1);
    peak = Math.max(peak, Math.abs(mix[i]));
  }
  const g = peak > 0 ? 0.9 / peak : 1;
  for (let i = 0; i < n; i++) mix[i] *= g;
  // Silence before the count-in is digital silence (as on a real file) apart from the noise floor.

  const truth: LabeledSegment[] = [{ start: 0, end: spans[0].t0, label: 'N' }];
  for (const sp of spans) truth.push({ start: sp.t0, end: sp.t1, label: sp.label });
  return { samples: mix, sampleRate: sr, truth, duration, bpm };
}

/* ------------------------------------------------------------------------------------------ */
/* Suite                                                                                       */
/* ------------------------------------------------------------------------------------------ */

const bar = (label: string): [string, number] => [label, 4];
const half = (label: string): [string, number] => [label, 2];

export const EVAL_SONGS: EvalSongSpec[] = [
  {
    id: 'pop-I-V-vi-IV-G',
    progression: ['G', 'D', 'Em', 'C', 'G', 'D/F#', 'Em', 'C'].map(bar),
    key: { tonic: 7, minor: false },
    bpm: 116,
    repeats: 2,
    style: 'pop',
  },
  {
    id: 'ii-V-I-C',
    progression: [bar('Dm7'), bar('G7'), bar('Cmaj7'), bar('Am7'), half('Em7'), half('A7'), bar('Dm7'), bar('G7'), bar('Cmaj7')],
    key: { tonic: 0, minor: false },
    bpm: 100,
    repeats: 2,
    style: 'ballad',
  },
  {
    id: 'blues-12bar-A7',
    progression: ['A7', 'D7', 'A7', 'A7', 'D7', 'D7', 'A7', 'A7', 'E7', 'D7', 'A7', 'E7'].map(bar),
    key: { tonic: 9, minor: false },
    bpm: 128,
    repeats: 2,
    style: 'blues',
  },
  {
    id: 'minor-Am-E7',
    progression: ['Am', 'F', 'C', 'E7', 'Am', 'Dm', 'E7', 'Am'].map(bar),
    key: { tonic: 9, minor: true },
    bpm: 92,
    repeats: 2,
    style: 'pop',
  },
  {
    id: 'piano-rock-F',
    progression: [
      bar('F'), bar('C7'), bar('A#'), bar('F/A'), bar('Dm'), bar('C7'), half('A#'), half('C'), bar('F'),
      bar('A#'), bar('C'), bar('Dm'), bar('A#'), bar('Gm7'), bar('C7'), bar('F'), bar('F'),
    ],
    key: { tonic: 5, minor: false },
    bpm: 140,
    repeats: 2,
    style: 'pianoRock',
  },
  {
    id: 'doowop-D',
    progression: ['D', 'Bm', 'G', 'A7'].map(bar),
    key: { tonic: 2, minor: false },
    bpm: 84,
    repeats: 3,
    style: 'ballad',
  },
  {
    id: 'rock-E-mixo',
    progression: ['E', 'D', 'A', 'E', 'B', 'A', 'E', 'E'].map(bar),
    key: { tonic: 4, minor: false },
    bpm: 148,
    repeats: 2,
    style: 'rock',
  },
  {
    id: 'ballad-C-7ths',
    progression: ['Cmaj7', 'Em7', 'Fmaj7', 'G7', 'Am7', 'Fmaj7', 'Dm7', 'G7'].map(bar),
    key: { tonic: 0, minor: false },
    bpm: 80,
    repeats: 2,
    style: 'ballad',
  },
];

export const EVAL_VARIANTS: EvalVariant[] = [
  { detuneCents: 0, seed: 1 },
  { detuneCents: -35, seed: 2, tempoFactor: 1.03, mix: 'dense' },
  { detuneCents: 20, seed: 3, tempoFactor: 0.97 },
  { detuneCents: -15, seed: 4, tempoFactor: 1.08, mix: 'dense' },
];

/** Different seeds / tunings / tempi, for checking that tuning on EVAL_VARIANTS generalises. */
export const HOLDOUT_VARIANTS: EvalVariant[] = [
  { detuneCents: -20, seed: 11, tempoFactor: 1.06 },
  { detuneCents: 35, seed: 12, tempoFactor: 0.94, mix: 'dense' },
  { detuneCents: -45, seed: 13 },
  { detuneCents: 10, seed: 14, tempoFactor: 0.9, mix: 'dense' },
];

function suite(variants: EvalVariant[]): EvalCase[] {
  return EVAL_SONGS.flatMap((spec) =>
    variants.map((variant) => ({
      id: `${spec.id}@${variant.detuneCents >= 0 ? '+' : ''}${variant.detuneCents}c${variant.mix === 'dense' ? '-dense' : ''}`,
      spec,
      variant,
    })),
  );
}

export const EVAL_SUITE: EvalCase[] = suite(EVAL_VARIANTS);
export const HOLDOUT_SUITE: EvalCase[] = suite(HOLDOUT_VARIANTS);

/** One pipeline component switched off per entry (`scripts/eval-chords.mjs --ablate`). */
export const EVAL_ABLATIONS: Array<{ name: string; options: AnalyzeOptions }> = [
  { name: '-tuning', options: { chroma: { tuning: false } } },
  { name: '-hpss', options: { chroma: { hpss: false } } },
  { name: '-nnls', options: { chroma: { nnls: false } } },
  { name: '+whitening', options: { chroma: { whitening: 1 } } },
  { name: 'hpcp-chroma', options: { chroma: { source: 'hpcp' } } },
  { name: '-beat-sync', options: { beatSync: false } },
  { name: '-bass', options: { chordModel: { bassWeight: 0 } } },
  { name: '-harm-decay', options: { chordModel: { harmonicDecay: 0 } } },
  { name: '-salience-N', options: { chordModel: { lowSalienceBonus: 0 } } },
  { name: '-key-prior', options: { key: 'none' } },
  { name: '-viterbi', options: { chordModel: { viterbi: false } } },
  { name: 'majmin-vocab', options: { chordModel: { vocabulary: 'majmin' } } },
];
