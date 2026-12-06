/**
 * Karplus-Strong strummed acoustic guitar, built from the absolute fret shapes in
 * `game/chordShapes.ts` (standard tuning). Deterministic for a given seed. Used by the mic tests
 * (no recorded audio anywhere) and available to the tutorial for a demo strum.
 *
 * Model per string: noise-burst excitation (pick-position comb + brightness lowpass) into a
 * delay line with a two-tap averaging loss filter and a first-order allpass for the fractional
 * delay (so tuning is accurate to a few cents). Strings are started 10–40 ms apart (low→high for
 * a down strum, high→low for an up strum), each gets a small random detune, and the mix goes
 * through a crude "body" (three resonant bandpasses + dry) and a DC-blocking highpass.
 */
import type { ChordLabel } from '../types';
import { chordShape, type ChordShape } from '../game/chordShapes';

/** MIDI notes of the open strings, low E → high e. */
export const OPEN_STRING_MIDI = [40, 45, 50, 55, 59, 64] as const;

export function midiToHz(m: number): number {
  return 440 * Math.pow(2, (m - 69) / 12);
}

/** Deterministic PRNG (mulberry32), returns [0, 1). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface StrumSynthOptions {
  /** Down = low string first (default), up = high string first. */
  direction?: 'down' | 'up';
  /** Time from the first to the last string, ms. Default 25 (down) / 15 (up). Clamped 0–80. */
  spreadMs?: number;
  /** Peak level of the rendered strum (0..1). Default 0.5. */
  velocity?: number;
  /** Seconds rendered. Default 2. */
  duration?: number;
  /** Max random detune per string, ± cents. Default 4. */
  detuneCents?: number;
  /** Ring time (~-60 dB) of the low E string, seconds. Higher strings ring shorter. Default 3. */
  ringSeconds?: number;
  /** Palm-muted chop: very short decay, darker. */
  palmMute?: boolean;
  /** 0..1 pick brightness. Default 0.7. */
  brightness?: number;
  /** Only strum this many strings (from the start side): up-strums often hit the top 3–4. */
  strings?: number;
  /** Fade-in of each string, ms (0 = pick attack; 5–15 ≈ soft thumb / brush). Default 0. */
  attackMs?: number;
  /** Apply the body filter. Default true. */
  body?: boolean;
  seed?: number;
}

/** MIDI notes the shape sounds, low → high (muted strings skipped). */
export function shapeMidi(shape: ChordShape): number[] {
  const out: number[] = [];
  shape.frets.forEach((f, i) => {
    if (f >= 0) out.push(OPEN_STRING_MIDI[i] + f);
  });
  return out;
}

function pluckString(
  out: Float32Array,
  offset: number,
  freq: number,
  sampleRate: number,
  ringSeconds: number,
  brightness: number,
  amp: number,
  rng: () => number,
  attack = 0,
): void {
  const D = sampleRate / freq; // total loop delay in samples
  const N = Math.max(2, Math.floor(D - 0.5 - 0.1));
  const frac = D - 0.5 - N; // in [0.1, 1.1)
  const C = (1 - frac) / (1 + frac);
  const g = Math.pow(0.001, 1 / (freq * ringSeconds));
  const line = new Float64Array(N);
  // Excitation: white noise → one-pole lowpass (brightness) → pick-position comb, DC removed.
  const a = 0.15 + 0.8 * (1 - Math.min(1, Math.max(0, brightness)));
  let lp = 0;
  const raw = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    lp = (1 - a) * (rng() * 2 - 1) + a * lp;
    raw[i] = lp;
  }
  const pick = Math.max(1, Math.round(N * 0.13));
  let mean = 0;
  for (let i = 0; i < N; i++) {
    line[i] = raw[i] - (i >= pick ? raw[i - pick] : 0);
    mean += line[i];
  }
  mean /= N;
  let peak = 1e-9;
  for (let i = 0; i < N; i++) {
    line[i] -= mean;
    peak = Math.max(peak, Math.abs(line[i]));
  }
  for (let i = 0; i < N; i++) line[i] *= amp / peak;

  let idx = 0;
  let prev = 0;
  let apX1 = 0;
  let apY1 = 0;
  const end = out.length;
  for (let n = offset; n < end; n++) {
    const cur = line[idx];
    if (n >= 0) out[n] += attack > 0 && n - offset < attack ? (cur * (n - offset)) / attack : cur;
    const lpv = g * 0.5 * (cur + prev);
    prev = cur;
    const ap = C * lpv + apX1 - C * apY1;
    apX1 = lpv;
    apY1 = ap;
    line[idx] = ap;
    idx++;
    if (idx === N) idx = 0;
  }
}

/** RBJ biquad bandpass (constant 0 dB peak gain), applied in place onto `dst += gain * bp(src)`. */
function addBandpass(src: Float32Array, dst: Float32Array, sampleRate: number, f0: number, q: number, gain: number): void {
  const w0 = (2 * Math.PI * f0) / sampleRate;
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w0)) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < src.length; i++) {
    const x = src[i];
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    dst[i] += gain * y;
  }
}

function bodyFilter(buf: Float32Array, sampleRate: number): Float32Array {
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = 0.8 * buf[i];
  addBandpass(buf, out, sampleRate, 105, 3, 0.5);
  addBandpass(buf, out, sampleRate, 210, 4, 0.35);
  addBandpass(buf, out, sampleRate, 420, 3, 0.2);
  // DC blocker / gentle highpass ~ 40 Hz.
  const r = Math.exp((-2 * Math.PI * 40) / sampleRate);
  let x1 = 0, y1 = 0;
  for (let i = 0; i < out.length; i++) {
    const x = out[i];
    const y = x - x1 + r * y1;
    x1 = x; y1 = y;
    out[i] = y;
  }
  return out;
}

/**
 * Render one strum of `chord` (label or shape). The first string sounds at sample 0, so the
 * strum's onset time is the buffer start. Returns null for "N"/unknown chords.
 */
export function synthStrum(chord: ChordLabel | ChordShape, sampleRate: number, opts: StrumSynthOptions = {}): Float32Array | null {
  const shape = typeof chord === 'string' ? chordShape(chord) : chord;
  if (!shape) return null;
  const rng = makeRng(opts.seed ?? 1);
  const dir = opts.direction ?? 'down';
  const duration = opts.duration ?? 2;
  const len = Math.max(1, Math.round(duration * sampleRate));
  const out = new Float32Array(len);
  let notes = shapeMidi(shape);
  if (dir === 'up') notes = notes.slice().reverse();
  if (opts.strings !== undefined) notes = notes.slice(0, Math.max(1, opts.strings));
  const spreadMs = Math.min(80, Math.max(0, opts.spreadMs ?? (dir === 'down' ? 25 : 15)));
  const spread = (spreadMs / 1000) * sampleRate;
  const detune = opts.detuneCents ?? 4;
  const ring = opts.palmMute ? 0.12 : (opts.ringSeconds ?? 3);
  const bright = opts.palmMute ? 0.25 : (opts.brightness ?? 0.7);
  notes.forEach((m, i) => {
    const step = notes.length > 1 ? spread / (notes.length - 1) : 0;
    // Slight timing irregularity between strings (±15 % of a step), never before sample 0.
    const jitter = i === 0 ? 0 : (rng() - 0.5) * 0.3 * step;
    const offset = Math.round(i * step + jitter);
    const cents = (rng() * 2 - 1) * detune;
    const f = midiToHz(m) * Math.pow(2, cents / 1200);
    // Higher strings ring a bit shorter; amplitude has a little per-string variation.
    const ringS = ring * Math.pow(midiToHz(OPEN_STRING_MIDI[0]) / midiToHz(m), 0.3);
    const amp = 0.8 + 0.4 * rng();
    pluckString(out, offset, f, sampleRate, ringS, bright, amp, rng, Math.round(((opts.attackMs ?? 0) / 1000) * sampleRate));
  });
  const res = opts.body === false ? out : bodyFilter(out, sampleRate);
  let peak = 1e-9;
  for (let i = 0; i < res.length; i++) peak = Math.max(peak, Math.abs(res[i]));
  const vel = opts.velocity ?? 0.5;
  for (let i = 0; i < res.length; i++) res[i] *= vel / peak;
  return res;
}

export interface StrumEvent extends StrumSynthOptions {
  /** Seconds from the start of the rendered buffer (the first string sounds here). */
  time: number;
  chord: ChordLabel;
}

export interface RenderOptions {
  /** Total length, seconds. Default: last strum + 2 s. */
  duration?: number;
  seed?: number;
  /**
   * Fade the previous strum out (8 ms) just before the next one starts, like a real guitar where
   * re-strumming / changing chord stops the old vibration. Default true. False = let everything ring.
   */
  damp?: boolean;
  /** White-noise RMS added to the result (e.g. 0.001 ≈ -60 dBFS). Default 0. */
  noiseRms?: number;
  /** Schroeder reverb; omit for none. */
  reverb?: ReverbOptions;
}

/** Mix a sequence of strums into one buffer (deterministic). */
export function renderStrums(events: readonly StrumEvent[], sampleRate: number, opts: RenderOptions = {}): Float32Array {
  const sorted = events.slice().sort((a, b) => a.time - b.time);
  const lastT = sorted.length ? sorted[sorted.length - 1].time : 0;
  const total = Math.round((opts.duration ?? lastT + 2) * sampleRate);
  const out = new Float32Array(total);
  const seed = opts.seed ?? 1;
  const damp = opts.damp ?? true;
  const fade = Math.round(0.008 * sampleRate);
  sorted.forEach((e, i) => {
    const s = synthStrum(e.chord, sampleRate, { duration: 3, ...e, seed: e.seed ?? seed * 7919 + i * 104729 });
    if (!s) return;
    const start = Math.round(e.time * sampleRate);
    let stop = s.length;
    if (damp && i + 1 < sorted.length) stop = Math.min(stop, Math.round(sorted[i + 1].time * sampleRate) - start);
    for (let n = 0; n < stop && start + n < total; n++) {
      if (start + n < 0) continue;
      let g = 1;
      if (damp && i + 1 < sorted.length && n > stop - fade) g = Math.max(0, (stop - n) / fade);
      out[start + n] += s[n] * g;
    }
  });
  let res = out;
  if (opts.reverb) res = addReverb(res, sampleRate, opts.reverb);
  if (opts.noiseRms) addNoise(res, opts.noiseRms, seed + 17);
  return res;
}

/** Add white noise of the given RMS in place. */
export function addNoise(buf: Float32Array, rms: number, seed = 3): Float32Array {
  const rng = makeRng(seed);
  const k = rms * Math.sqrt(3); // uniform [-1,1] has RMS 1/sqrt(3)
  for (let i = 0; i < buf.length; i++) buf[i] += (rng() * 2 - 1) * k;
  return buf;
}

export interface ReverbOptions {
  /** Wet level 0..1. Default 0.25. */
  mix?: number;
  /** Approximate RT60 in seconds. Default 0.8. */
  rt60?: number;
}

/** Small Schroeder reverb (4 combs + 2 allpasses). Returns a new buffer. */
export function addReverb(buf: Float32Array, sampleRate: number, opts: ReverbOptions = {}): Float32Array {
  const mix = opts.mix ?? 0.25;
  const rt60 = Math.max(0.05, opts.rt60 ?? 0.8);
  const wet = new Float32Array(buf.length);
  for (const ms of [29.7, 37.1, 41.1, 43.7]) {
    const d = Math.round((ms / 1000) * sampleRate);
    const g = Math.pow(0.001, ms / 1000 / rt60);
    const line = new Float32Array(d);
    let idx = 0;
    for (let i = 0; i < buf.length; i++) {
      const y = line[idx];
      line[idx] = buf[i] + g * y;
      wet[i] += y * 0.25;
      idx = idx + 1 === d ? 0 : idx + 1;
    }
  }
  for (const [ms, g] of [[5, 0.7], [1.7, 0.7]] as const) {
    const d = Math.round((ms / 1000) * sampleRate);
    const line = new Float32Array(d);
    let idx = 0;
    for (let i = 0; i < wet.length; i++) {
      const delayed = line[idx];
      const x = wet[i];
      const y = -g * x + delayed;
      line[idx] = x + g * y;
      wet[i] = y;
      idx = idx + 1 === d ? 0 : idx + 1;
    }
  }
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = (1 - mix) * buf[i] + mix * wet[i];
  return out;
}
