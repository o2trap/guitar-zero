/**
 * MicAnalyzer — the whole mic DSP pipeline as a pure class: mono sample blocks in (with their
 * AudioContext frame index), onset + chord-feature events out. The browser runs it inside a
 * dedicated Worker (`mic-worker.ts`) fed straight from the AudioWorklet; tests run the very same
 * class in Node on synthesised audio.
 *
 * Pipeline per block:
 *   samples → ring buffer → analysis frames (frameSize, hop = frameSize/4; 1024/256 at 44.1/48 kHz
 *   ≈ 21 ms / 5.3 ms) → OnsetDetector → for every onset a chroma window [onset + 30 ms,
 *   onset + 200 ms) (cut short just before the next onset) → `analyzeChroma` → StrumFeatures.
 *
 * Chord MATCHING (cheap: 24 dot products) is left to `buildStrum`, so it can run where the
 * expected chord is known (main thread) without shipping a callback into the Worker.
 *
 * Timing: a sample's time is `(startFrame + i) / sampleRate` — the AudioContext frame at which it
 * reached the AudioWorklet. Block size and the sample's position inside the block are therefore
 * already compensated. NOT compensated: the device/OS input latency between the air and the
 * worklet (typically 5–40 ms) — calibration measures that together with output latency.
 *
 * Noise floor: during the first `noiseLearnSeconds` nothing triggers; the 30th percentile of frame
 * RMS and the 90th percentile of flux become the gate and δ. Afterwards the floor only tracks
 * DOWN (a quieter room), never up, so playing cannot deafen the detector. `relearnNoise()` restarts.
 */
import type { ChordLabel } from '../types';
import { analyzeChroma, type ChromaOptions } from './chroma';
import { matchChord, type ChordMatchOptions, DEFAULT_CHORD_MATCH_OPTIONS } from './chordMatch';
import { OnsetDetector, type Onset, type OnsetOptions } from './onset';

export interface StrumFeatures {
  /** Onset time, AudioContext seconds (input latency not removed). */
  ctxTime: number;
  /** Onset strength (flux ÷ threshold, ≥ 1). */
  onsetStrength: number;
  /** Loudness 0..1: window RMS mapped from -60 dBFS (0) to 0 dBFS (1). */
  strength: number;
  /** 12-bin chroma of the post-onset window (zeros when too short / silent). */
  chroma: Float32Array;
  /** 0..1 tonal share of the window spectrum (≈0 for noise / muted chops). */
  tonalness: number;
  rms: number;
  /** Length of the chroma window actually used, ms. */
  windowMs: number;
}

export interface Strum {
  /** AudioContext time of the strum's attack as it reached the worklet (input latency NOT removed). */
  ctxTime: number;
  /** 0..1 loudness (window RMS, -60 dBFS → 0, 0 dBFS → 1). */
  strength: number;
  /** Detected chord ("N" when no clear chord). */
  chord: ChordLabel;
  /** true/false when an expected chord was given; undefined when none (or unclear + lenient preset). */
  chordOk?: boolean;
  /** 0..1 confidence of `chord`. */
  confidence: number;
}

export type MicAnalyzerEvent =
  | { type: 'onset'; onset: Onset }
  | { type: 'features'; features: StrumFeatures };

export interface MicAnalyzerOptions {
  sampleRate: number;
  onset?: Partial<OnsetOptions>;
  chroma?: Partial<ChromaOptions>;
  /** Chroma window starts this long after the onset (skips the pick noise, lets all strings sound). */
  chromaDelayMs?: number;
  /** Chroma window length. */
  chromaWindowMs?: number;
  /**
   * Shorter windows (next strum came too soon) give an empty chroma. Windows cut below 90 ms
   * first start earlier (down to onset + 12 ms) to keep ~90 ms.
   */
  minChromaMs?: number;
  /** Gap kept before the next onset when a window is cut short. */
  chromaGuardMs?: number;
  noiseLearnSeconds?: number;
  /** Learned floor is clamped to this (so strumming during learning cannot deafen us). */
  maxNoiseFloor?: number;
  /** Time constant of `level()`, ms. */
  levelTimeConstantMs?: number;
}

interface Pending {
  onset: Onset;
  /** Absolute sample index of the onset. */
  at: number;
  start: number;
  end: number;
  limit: number;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
}

export class MicAnalyzer {
  readonly sampleRate: number;
  readonly detector: OnsetDetector;
  private readonly frameSize: number;
  private readonly hop: number;
  private readonly buf: Float32Array;
  private readonly mask: number;
  private readonly frame: Float32Array;
  private readonly chromaOpts: Partial<ChromaOptions>;
  private readonly delay: number;
  private readonly win: number;
  private readonly minWin: number;
  private readonly shortWin: number;
  private readonly minDelay: number;
  private readonly guard: number;
  private readonly lookahead: number;
  private readonly learnFrames: number;
  private readonly maxFloor: number;
  private readonly levelTau: number;

  /** One past the last absolute sample index received; null before the first block. */
  private end: number | null = null;
  private nextFrame = 0;
  private pending: Pending[] = [];
  private learnRms: number[] = [];
  private learnFlux: number[] = [];
  private learnedFrames = 0;
  private learning = true;
  private floor = 0;
  private fluxLevel = 0;
  private learnedFloor = 0;
  private levelSq = 0;

  constructor(options: MicAnalyzerOptions) {
    const sr = options.sampleRate;
    this.sampleRate = sr;
    this.detector = new OnsetDetector({ sampleRate: sr, ...options.onset });
    this.frameSize = this.detector.opts.frameSize;
    this.hop = this.detector.opts.hopSize;
    let size = 1;
    while (size < sr * 2) size <<= 1;
    this.buf = new Float32Array(size);
    this.mask = size - 1;
    this.frame = new Float32Array(this.frameSize);
    this.chromaOpts = options.chroma ?? {};
    this.delay = Math.round(((options.chromaDelayMs ?? 30) / 1000) * sr);
    this.win = Math.round(((options.chromaWindowMs ?? 170) / 1000) * sr);
    this.minWin = Math.round(((options.minChromaMs ?? 60) / 1000) * sr);
    this.shortWin = Math.round(0.09 * sr);
    this.minDelay = Math.round(0.012 * sr);
    this.guard = Math.round(((options.chromaGuardMs ?? 5) / 1000) * sr);
    this.lookahead = this.frameSize + 2 * this.hop;
    this.learnFrames = Math.max(1, Math.round(((options.noiseLearnSeconds ?? 1) * sr) / this.hop));
    this.maxFloor = options.maxNoiseFloor ?? 0.02;
    this.levelTau = (options.levelTimeConstantMs ?? 60) / 1000;
    this.detector.enabled = false;
  }

  /** Smoothed input RMS (0..1), for a level meter. */
  level(): number {
    return Math.sqrt(this.levelSq);
  }

  /** Learned noise-floor RMS (0 while still learning). */
  get noiseFloor(): number {
    return this.floor;
  }

  /** True during the initial noise-floor learning period (no onsets reported). */
  get isLearning(): boolean {
    return this.learning;
  }

  /** Start learning the noise floor again (ask the player to keep quiet for a second). */
  relearnNoise(): void {
    this.learning = true;
    this.learnRms = [];
    this.learnFlux = [];
    this.learnedFrames = 0;
    this.detector.enabled = false;
  }

  /**
   * Feed a block of mono samples whose first sample is AudioContext frame `startFrame`. Blocks
   * may have any length. A gap (dropped blocks) resets the onset state; pending chroma windows
   * are cut at the gap.
   */
  process(samples: Float32Array, startFrame: number): MicAnalyzerEvent[] {
    const events: MicAnalyzerEvent[] = [];
    if (samples.length === 0) return events;
    if (this.end === null || startFrame !== this.end) {
      if (this.end !== null) {
        // Discontinuity: finish what we can with the data we have, then restart framing.
        for (const p of this.pending) p.limit = Math.min(p.limit, this.end);
        this.flushPending(events, true);
        this.detector.reset();
      }
      this.nextFrame = startFrame;
    }
    // Level meter.
    let ss = 0;
    for (let i = 0; i < samples.length; i++) ss += samples[i] * samples[i];
    const a = Math.exp(-samples.length / this.sampleRate / this.levelTau);
    this.levelSq = a * this.levelSq + (1 - a) * (ss / samples.length);

    for (let i = 0; i < samples.length; i++) this.buf[(startFrame + i) & this.mask] = samples[i];
    this.end = startFrame + samples.length;

    const sr = this.sampleRate;
    while (this.nextFrame + this.frameSize <= this.end) {
      const f0 = this.nextFrame;
      for (let i = 0; i < this.frameSize; i++) this.frame[i] = this.buf[(f0 + i) & this.mask];
      const onset = this.detector.push(this.frame, f0 / sr);
      this.trackNoise();
      if (onset) {
        events.push({ type: 'onset', onset });
        const idx = Math.round(onset.time * sr);
        for (const p of this.pending) p.limit = Math.min(p.limit, idx - this.guard);
        const start = idx + this.delay;
        this.pending.push({ onset, at: idx, start, end: start + this.win, limit: Infinity });
      }
      this.nextFrame += this.hop;
    }
    this.flushPending(events, false);
    return events;
  }

  private trackNoise(): void {
    const rms = this.detector.lastRms;
    if (this.learning) {
      this.learnRms.push(rms);
      this.learnFlux.push(this.detector.lastFlux);
      if (++this.learnedFrames >= this.learnFrames) {
        this.floor = Math.min(this.maxFloor, percentile(this.learnRms, 0.3));
        this.learnedFloor = this.floor;
        this.fluxLevel = 2 * percentile(this.learnFlux, 0.9);
        this.detector.setNoiseFloor(this.floor, this.fluxLevel);
        this.learning = false;
        this.detector.enabled = true;
        this.learnRms = [];
        this.learnFlux = [];
      }
    } else if (rms < this.floor && this.floor > this.learnedFloor * 0.25) {
      // Track a quieter room, but never below a quarter of the learned floor (digital silence
      // from a muted / unplugged input must not make the gate hair-trigger).
      this.floor = Math.max(this.learnedFloor * 0.25, 0.9 * this.floor + 0.1 * rms);
      this.detector.setNoiseFloor(this.floor, this.fluxLevel);
    }
  }

  private flushPending(events: MicAnalyzerEvent[], force: boolean): void {
    const end = this.end ?? 0;
    while (this.pending.length > 0) {
      const p = this.pending[0];
      const stop = Math.min(p.end, p.limit);
      const limited = p.limit < p.end;
      const ready = force || end >= stop + (limited ? 0 : this.lookahead);
      if (!ready) break;
      this.pending.shift();
      events.push({ type: 'features', features: this.features(p, Math.min(stop, end)) });
    }
  }

  private features(p: Pending, stop: number): StrumFeatures {
    const sr = this.sampleRate;
    const oldest = (this.end ?? 0) - this.buf.length;
    let start = p.start;
    // Fast strumming cut the window short: start earlier (but after the attack) to keep enough
    // frequency resolution for the low strings.
    if (stop - start < this.shortWin) start = Math.max(p.at + this.minDelay, Math.min(start, stop - this.shortWin));
    start = Math.max(start, oldest);
    const len = Math.max(0, stop - start);
    let chroma = new Float32Array(12);
    let tonalness = 0;
    let rms = 0;
    if (len > 0) {
      const w = new Float32Array(len);
      for (let i = 0; i < len; i++) w[i] = this.buf[(start + i) & this.mask];
      let ss = 0;
      for (let i = 0; i < len; i++) ss += w[i] * w[i];
      rms = Math.sqrt(ss / len);
      if (len >= this.minWin) {
        const a = analyzeChroma(w, sr, this.chromaOpts);
        chroma = a.chroma;
        tonalness = a.tonalness;
      }
    }
    const db = rms > 0 ? 20 * Math.log10(rms) : -120;
    return {
      ctxTime: p.onset.time,
      onsetStrength: p.onset.strength,
      strength: Math.max(0, Math.min(1, (db + 60) / 60)),
      chroma,
      tonalness,
      rms,
      windowMs: (len / sr) * 1000,
    };
  }
}

/**
 * Turn features into a Strum, matching against the chord expected at that moment. Windows with
 * tonalness below `opts.minTonalness` count as "no chord" (→ `opts.unclear`).
 */
export function buildStrum(f: StrumFeatures, expected: ChordLabel | null | undefined, opts: Partial<ChordMatchOptions> = {}): Strum {
  const o = { ...DEFAULT_CHORD_MATCH_OPTIONS, ...opts };
  const chroma = f.tonalness >= o.minTonalness ? f.chroma : new Float32Array(12);
  const m = matchChord(chroma, expected, o);
  const s: Strum = { ctxTime: f.ctxTime, strength: f.strength, chord: m.best, confidence: m.confidence };
  if (m.chordOk !== undefined) s.chordOk = m.chordOk;
  return s;
}
