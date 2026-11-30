/**
 * Chord + beat analysis with essentia.js. Pure and synchronous: give it an Essentia instance,
 * the WASM module and mono samples; get a `Chart`. Runs unchanged in Node (tests) and in the
 * analysis Web Worker.
 *
 * Pipeline (44.1 kHz mono), default 'hmm' engine (ANALYSIS_VERSION 2, Chordino-like):
 *  1. Resample to 44100 Hz if needed (windowed sinc).
 *  2. Beats: RhythmExtractor2013 (multifeature), run on <=120 s chunks with 10 s overlap and
 *     stitched, so WASM heap stays bounded for long songs (the Emscripten heap never shrinks).
 *  3. Chroma (chroma.ts): 16384-sample Hann frames, hop 4096, framed in JS (the song is never copied
 *     into WASM at once; every vector is deleted) -> essentia Spectrum -> log-frequency spectrum ->
 *     harmonic/percussive separation -> global tuning estimate + correction -> NNLS note
 *     transcription -> 12-bin treble and bass chroma.
 *  4. Frames (beatSync.ts): median chroma per beat when beat confidence >= 0.3, else per 0.25 song
 *     seconds. Frames quieter than -40 dB relative to the loud parts (or -60 dBFS) are silent.
 *  5. Decoding (chordModel.ts): key estimate (essentia Key on the mean chroma, refined from a first
 *     decoding pass), then Viterbi over N + 12 x {maj, min, 7, maj7, m7} with templates, bass-root
 *     evidence, a low-salience "N" model, strong self-transitions and a mild key prior.
 *  6. Segments: merge runs, absorb blips < 0.35 s (boundaries are already on beats).
 *  7. Levels: beginner / advanced / pro chord lists + strum targets (see difficulty.ts; beginner
 *     reduces 7ths to triads). `analyzeRaw` stops before this step (used by the YouTube quick scan,
 *     which maps times first); `includeScores` adds the per-frame chord log-likelihoods.
 *
 * The 'legacy' engine (ANALYSIS_VERSION 1 behaviour, kept for comparison in scripts/eval-chords.mjs)
 * replaces 3-6 by: 4096-sample HPCP frames -> ChordsDetection (0.75 s window, maj/min) -> refine
 * boundaries with unsmoothed chroma (refine.ts) -> snap to beats.
 *
 * Time-scaled input (`timeScale`, e.g. 2 for audio captured at 2x speed with pitch preserved):
 * every duration threshold (fallback frame length, HPSS radius, chord-length prior, minimum chord
 * length; legacy: chord window, refine radius, snap cap) is interpreted in SONG seconds, i.e.
 * divided by `timeScale` in audio seconds, and beat tracking runs on the audio slowed back to 1x by
 * resampling (pitch drops, which onset-based beat tracking does not mind, and the tempo is back
 * inside RhythmExtractor2013's 40-208 bpm range). Output times are still in AUDIO seconds of the
 * input; the caller maps them to song time.
 */
import type { AnalysisProgress, BeatInfo, Chart, ChordEvent, ChordLabel } from '../types';
import type { EssentiaInstance, EssentiaWASMModule, VectorFloat } from './essentiaTypes';
import { resample } from './resample';
import { buildAllLevels } from './difficulty';
import { refineBoundaries } from './refine';
import { NO_CHORD, absorbShort, framesToEvents, medianInterval, normalizeEvents } from './segments';
import { computeChroma, type ChromaOptions } from './chroma';
import { aggregate, beatGrid, fixedGrid } from './beatSync';
import {
  decodeChords,
  emissionLogLik,
  keyFromChords,
  keyFromProfile,
  keyNameToPc,
  type ChordModelOptions,
  type Key,
} from './chordModel';

export type { Key } from './chordModel';

/**
 * Per-frame chord evidence (only with `includeScores`, hmm engine), for external decoders such as
 * aligning a pasted chord sheet to the audio with a constrained Viterbi.
 */
export interface ChordScores {
  /**
   * The decoding frames (beats, or beat halves, or 0.25 song-second steps without a usable beat
   * grid), in the SAME time base as `RawAnalysis.chords` / `beat`: seconds of the input audio
   * (map them like the chords when `timeScale` != 1). Contiguous, covering [0, duration].
   */
  frames: Array<{ start: number; end: number }>;
  /** Labels, app naming; `vocab[0]` is "N". */
  vocab: ChordLabel[];
  /**
   * Emission log-likelihoods, frames x vocab, row-major (`logLik[f * vocab.length + v]`), exactly as
   * the HMM uses them but WITHOUT the key prior. Silent frames: 0 for "N", -50 for chords.
   */
  logLik: Float32Array;
  /** Key used for the prior (null if none could be estimated). */
  key: Key | null;
  /** Song seconds per audio second the frames were analysed with (the `timeScale` option). */
  timeScale: number;
  /**
   * Only with `includeFeatures` (evaluation tooling, e.g. scripts/benchmark): the decoder's input
   * per frame (same frames) and its raw Viterbi output, before short chords are absorbed.
   */
  features?: ChordFeatures;
}

/** Per-frame decoder input + output (`AnalyzeOptions.includeFeatures`). Chroma bins: C = 0. */
export interface ChordFeatures {
  /** frames x 12, row-major, as aggregated per frame (before the model's own normalisation). */
  treble: Float32Array;
  bass: Float32Array;
  /** Frame RMS and the silence flag the model used. */
  rms: Float32Array;
  silent: Uint8Array;
  /** Tonal salience (chroma energy relative to the median non-silent frame). */
  salience: Float32Array;
  /** Viterbi label per frame (with the key prior). */
  labels: ChordLabel[];
}

/** Analysis output before levels are built (times in seconds of the analysed audio). */
export interface RawAnalysis {
  chords: ChordEvent[];
  beat: BeatInfo;
  /** Length of the analysed audio in seconds. */
  duration: number;
  version: number;
  /** Present only when requested with `includeScores: true` (hmm engine). */
  scores?: ChordScores;
}

/**
 * Bump to invalidate cached analyses. 2: NNLS-style chroma + beat-synchronous HMM decoding with a
 * 7th-chord vocabulary ("7", "maj7", "m7" labels may now appear).
 */
export const ANALYSIS_VERSION = 2;
export const ANALYSIS_SAMPLE_RATE = 44100;

const FRAME_SIZE = 4096;
const HOP_SIZE = 2048;
/**
 * ChordsDetection averaging window (seconds). 0.75 s scored best on our synthetic suite
 * (6 progressions x 3 seeds x 2 strum rates: 36/36 correct, boundaries within 0.08 s, vs 35/36
 * at 1 s); not yet tuned on real recordings.
 */
const CHORD_WINDOW_SECONDS = 0.75;
/** Minimum chord event length in the raw chart (seconds). */
const MIN_CHORD_SECONDS = 0.35;
/** RhythmExtractor2013 chunking. */
const BEAT_CHUNK_SECONDS = 120;
const BEAT_OVERLAP_SECONDS = 10;
/** Don't leave a final beat chunk shorter than this; extend the previous one instead. */
const BEAT_MIN_TAIL_SECONDS = 30;
/** RhythmExtractor2013 multifeature confidence is in [0, 5.32]; we report it scaled to [0, 1]. */
const RHYTHM_CONFIDENCE_MAX = 5.32;
/** Max distance (song seconds) a boundary may move when snapping to a beat. */
const SNAP_CAP_SECONDS = 0.25;
/** Boundary refinement search radius (song seconds). */
const REFINE_RADIUS_SECONDS = 0.6;
/** Snap chord boundaries to beats when normalised confidence is at least this (~1.6 raw). */
export const SNAP_MIN_CONFIDENCE = 0.3;
/** Fallback tempo when beat tracking fails (beats are then synthetic and confidence is 0). */
const FALLBACK_BPM = 120;

/** hmm engine: chroma hop (samples at 44.1 kHz). */
const CHROMA_HOP = 4096;
/** hmm engine: decode on the beat grid when normalised beat confidence is at least this. */
export const BEAT_SYNC_MIN_CONFIDENCE = 0.3;
/** hmm engine: frame length (song seconds) when the beat grid is not used. */
const FALLBACK_STEP_SECONDS = 0.25;
/** hmm engine: harmonic/percussive separation time radius (song seconds). */
const HPSS_SECONDS = 0.4;

/** Silence gate: frames below max(ABS, REL * p95(frame RMS)) are "N". */
const SILENCE_ABS_RMS = 1e-3; // -60 dBFS
const SILENCE_REL_RMS = 0.01; // -40 dB below loud frames

/** Overall progress budget per stage (fractions of 0..1). */
const STAGE_SPAN = { decode: [0, 0.05], beats: [0.05, 0.5], chroma: [0.5, 0.92], chords: [0.92, 1] } as const;

export type ProgressCallback = (p: AnalysisProgress) => void;

/** Tuning knobs (defaults are what the app uses; exposed for tests/experiments). */
export interface AnalyzeOptions {
  /** ChordsDetection averaging window in seconds. Default 0.75. */
  chordWindowSeconds?: number;
  /** Re-place chord boundaries using unsmoothed chroma. Default true. */
  refineBoundaries?: boolean;
  /** Snap boundaries to beats when beat confidence >= SNAP_MIN_CONFIDENCE. Default true. */
  snapToBeats?: boolean;
  /**
   * Song seconds per audio second of the input (2 = captured at 2x, pitch preserved). Duration
   * thresholds are interpreted in song time; output times stay in audio seconds. Default 1.
   */
  timeScale?: number;
  /**
   * Chord engine. 'hmm' (default, ANALYSIS_VERSION 2): tuned NNLS-style treble/bass chroma with
   * harmonic/percussive separation, beat-synchronous frames and Viterbi decoding over
   * {maj, min, 7, maj7, m7, N} with a key prior. 'legacy': ANALYSIS_VERSION 1 pipeline (HPCP +
   * ChordsDetection, maj/min only); `chordWindowSeconds`, `refineBoundaries` and `snapToBeats` only
   * apply to it.
   */
  engine?: 'hmm' | 'legacy';
  /** hmm engine experiment knobs (evaluation / ablation). `source: 'hpcp'` swaps the chroma front end. */
  chroma?: Omit<ChromaOptions, 'hpssSeconds'> & { source?: 'nnls' | 'hpcp' };
  /** hmm engine: chord model overrides (see chordModel.ts DEFAULT_CHORD_MODEL). */
  chordModel?: Partial<ChordModelOptions>;
  /** hmm engine: aggregate chroma per beat when beat confidence allows. Default true. */
  beatSync?: boolean;
  /** hmm engine: frames per beat on the beat grid. Default 1. */
  beatSubdivisions?: number;
  /** hmm engine: per-frame aggregation. Default 'median'. */
  aggregation?: 'median' | 'mean';
  /**
   * hmm engine: key estimate for the prior. 'chords' (default): essentia Key on the mean chroma,
   * then re-estimated from a first decoding pass. 'essentia' / 'profile': chroma only. 'none': no prior.
   */
  key?: 'chords' | 'essentia' | 'profile' | 'none';
  /** Also return per-frame emission scores (`RawAnalysis.scores`; hmm engine only). Default false. */
  includeScores?: boolean;
  /** With `includeScores`: also attach `scores.features` (per-frame chroma etc.). Default false. */
  includeFeatures?: boolean;
}

/**
 * Analyse mono samples. `onProgress` receives `{stage, progress}` where `progress` is the OVERALL
 * fraction complete (0..1, monotonic), ending with `{stage: 'done', progress: 1}`.
 */
export function analyzeSamples(
  essentia: EssentiaInstance,
  EssentiaWASM: EssentiaWASMModule,
  samples: Float32Array,
  sampleRate: number,
  onProgress?: ProgressCallback,
  options: AnalyzeOptions = {},
): Chart {
  const raw = analyzeRawInternal(essentia, EssentiaWASM, samples, sampleRate, onProgress, options);
  const levels = buildAllLevels(raw.chords, raw.beat, raw.duration);
  raw.report('done', 1);
  return { chords: raw.chords, beat: raw.beat, duration: raw.duration, levels, version: ANALYSIS_VERSION };
}

/**
 * Like `analyzeSamples` but without building levels: chords + beats in seconds of the input audio.
 * With `options.timeScale` != 1 the caller maps these times to song time and builds levels itself.
 */
export function analyzeRaw(
  essentia: EssentiaInstance,
  EssentiaWASM: EssentiaWASMModule,
  samples: Float32Array,
  sampleRate: number,
  onProgress?: ProgressCallback,
  options: AnalyzeOptions = {},
): RawAnalysis {
  const raw = analyzeRawInternal(essentia, EssentiaWASM, samples, sampleRate, onProgress, options);
  raw.report('done', 1);
  const out: RawAnalysis = { chords: raw.chords, beat: raw.beat, duration: raw.duration, version: ANALYSIS_VERSION };
  if (options.includeScores && raw.scores) out.scores = raw.scores;
  return out;
}

function analyzeRawInternal(
  essentia: EssentiaInstance,
  EssentiaWASM: EssentiaWASMModule,
  samples: Float32Array,
  sampleRate: number,
  onProgress: ProgressCallback | undefined,
  options: AnalyzeOptions,
): RawAnalysis & { report: ReturnType<typeof makeReporter> } {
  if (!(sampleRate > 0)) throw new RangeError(`Invalid sample rate: ${sampleRate}`);
  const timeScale = options.timeScale ?? 1;
  if (!(timeScale > 0) || !Number.isFinite(timeScale)) throw new RangeError(`Invalid timeScale: ${timeScale}`);
  const duration = samples.length / sampleRate;
  const report = makeReporter(onProgress);

  report('decode', 0);
  const x = sampleRate === ANALYSIS_SAMPLE_RATE ? samples : resample(samples, sampleRate, ANALYSIS_SAMPLE_RATE);
  report('decode', 1);

  if (x.length < FRAME_SIZE) {
    const beat = scaleBeat(fallbackBeats(duration * timeScale), timeScale);
    return { chords: [], beat, duration, version: ANALYSIS_VERSION, report };
  }

  // Beat tracking at the original tempo: resampling by `timeScale` and reading the result at the
  // analysis rate slows the audio back to 1x (and lowers its pitch, which onset detection tolerates).
  const beatInput =
    timeScale === 1 ? x : resample(x, ANALYSIS_SAMPLE_RATE, Math.round(ANALYSIS_SAMPLE_RATE * timeScale));
  const beat = scaleBeat(
    detectBeats(essentia, beatInput, (f) => report('beats', f)),
    timeScale,
  );
  if (options.engine === 'legacy') {
    const chords = legacyChords(essentia, EssentiaWASM, x, beat, duration, timeScale, options, report);
    return { chords, beat, duration, version: ANALYSIS_VERSION, report };
  }
  const { chords, scores } = hmmChords(essentia, x, beat, duration, timeScale, options, report);
  return { chords, beat, duration, version: ANALYSIS_VERSION, report, scores };
}


/** ANALYSIS_VERSION 1 chord pipeline (HPCP + ChordsDetection + refine + snap), kept for comparison. */
function legacyChords(
  essentia: EssentiaInstance,
  EssentiaWASM: EssentiaWASMModule,
  x: Float32Array,
  beat: BeatInfo,
  duration: number,
  timeScale: number,
  options: AnalyzeOptions,
  report: (stage: AnalysisProgress['stage'], f: number) => void,
): ChordEvent[] {
  const { labels, strengths, hpcp } = detectChordFrames(
    essentia,
    EssentiaWASM,
    x,
    (options.chordWindowSeconds ?? CHORD_WINDOW_SECONDS) / timeScale,
    report,
  );

  const hop = HOP_SIZE / ANALYSIS_SAMPLE_RATE;
  const snap = (options.snapToBeats ?? true) && beat.confidence >= SNAP_MIN_CONFIDENCE;
  const ibi = medianInterval(beat.beats);
  return framesToEvents(labels, strengths, hop, {
    minDuration: MIN_CHORD_SECONDS / timeScale,
    duration,
    beats: snap ? beat.beats : undefined,
    snapTolerance: snap && ibi > 0 ? Math.min(SNAP_CAP_SECONDS / timeScale, 0.35 * ibi) : undefined,
    refine:
      options.refineBoundaries === false
        ? undefined
        : (evs) => refineBoundaries(evs, hpcp, hop, REFINE_RADIUS_SECONDS / timeScale),
  });
}

/**
 * ANALYSIS_VERSION 2 chord pipeline: chroma (chroma.ts) -> beat-synchronous median frames
 * (beatSync.ts) -> key estimate -> Viterbi decoding (chordModel.ts) -> events.
 */
function hmmChords(
  essentia: EssentiaInstance,
  x: Float32Array,
  beat: BeatInfo,
  duration: number,
  timeScale: number,
  options: AnalyzeOptions,
  report: (stage: AnalysisProgress['stage'], f: number) => void,
): { chords: ChordEvent[]; scores?: ChordScores } {
  const sr = ANALYSIS_SAMPLE_RATE;
  report('chroma', 0);
  const { source = 'nnls', hopSize = CHROMA_HOP, ...chromaOpts } = options.chroma ?? {};
  const ch =
    source === 'hpcp'
      ? hpcpChroma(essentia, x, (f) => report('chroma', f))
      : computeChroma(essentia, x, sr, { ...chromaOpts, hopSize, hpssSeconds: HPSS_SECONDS / timeScale }, (f) =>
          report('chroma', f),
        );
  report('chroma', 1);
  report('chords', 0);

  const frameSeconds = ch.hopSize / sr;
  const useBeats = (options.beatSync ?? true) && beat.confidence >= BEAT_SYNC_MIN_CONFIDENCE && beat.beats.length >= 4;
  // One frame per beat by default (two per beat for slow tempi was tried: -0.6 majmin on the suite).
  const subdivisions = options.beatSubdivisions ?? 1;
  const bounds = useBeats
    ? beatGrid(beat.beats, duration, Math.max(1, Math.round(subdivisions)))
    : fixedGrid(duration, FALLBACK_STEP_SECONDS / timeScale);
  const n = bounds.length - 1;
  if (n <= 0) return { chords: [] };
  const agg = aggregate(bounds, frameSeconds, ch.treble, ch.bass, ch.rms, options.aggregation ?? 'median');
  const gate = Math.max(SILENCE_ABS_RMS, SILENCE_REL_RMS * percentile(ch.rms, 0.95));
  const silent = new Uint8Array(n);
  const durations = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    silent[j] = agg.rms[j] < gate ? 1 : 0;
    durations[j] = (bounds[j + 1] - bounds[j]) * timeScale;
  }
  const salience = tonalSalience(agg.treble, agg.bass, silent);
  const input = { treble: agg.treble, bass: agg.bass, silent, durations, salience };
  const keyMode = options.key ?? 'chords';
  let key: Key | null = null;
  if (keyMode !== 'none') {
    const profile = chromaProfile(agg.treble, agg.bass, silent, durations);
    key = keyFromChroma(essentia, profile, keyMode === 'profile' ? 'profile' : 'essentia');
    if (keyMode === 'chords') {
      // Two passes: decode with the chroma key, then re-estimate the key from the chords found
      // (far more robust between neighbouring keys) and decode again.
      const first = decodeChords(input, key, options.chordModel);
      key = keyFromChords(first.labels, durations, profile) ?? key;
    }
  }
  const { labels, confidence } = decodeChords(input, key, options.chordModel);
  let scores: ChordScores | undefined;
  if (options.includeScores) {
    const { vocab, logLik } = emissionLogLik(input, options.chordModel);
    const frames: ChordScores['frames'] = [];
    for (let j = 0; j < n; j++) frames.push({ start: bounds[j], end: bounds[j + 1] });
    scores = { frames, vocab, logLik, key, timeScale };
    if (options.includeFeatures) scores.features = { treble: agg.treble, bass: agg.bass, rms: agg.rms, silent, salience, labels: [...labels] };
  }
  report('chords', 0.5);

  const events: ChordEvent[] = [];
  for (let j = 0; j < n; j++) {
    events.push({
      time: bounds[j],
      duration: bounds[j + 1] - bounds[j],
      chord: labels[j],
      strength: labels[j] === NO_CHORD ? 0 : confidence[j],
    });
  }
  const merged = absorbShort(events, MIN_CHORD_SECONDS / timeScale);
  for (const e of merged) e.strength = e.chord === NO_CHORD ? 0 : Math.min(1, Math.max(0.01, e.strength ?? 0));
  return { chords: normalizeEvents(merged, duration), scores };
}

/** Chroma energy per frame relative to the median over non-silent frames (see DecodeInput.salience). */
function tonalSalience(treble: Float32Array, bass: Float32Array, silent: Uint8Array): Float32Array {
  const n = silent.length;
  const energy = new Float32Array(n);
  const voiced: number[] = [];
  for (let j = 0; j < n; j++) {
    let e = 0;
    for (let k = 0; k < 12; k++) e += treble[j * 12 + k] + bass[j * 12 + k];
    energy[j] = e;
    if (!silent[j]) voiced.push(e);
  }
  voiced.sort((a, b) => a - b);
  const med = voiced.length ? voiced[voiced.length >> 1] : 0;
  return energy.map((e) => (med > 0 ? e / med : 0));
}

/** Duration-weighted mean of the normalised treble chroma + half the normalised bass chroma (C = 0). */
function chromaProfile(treble: Float32Array, bass: Float32Array, silent: Uint8Array, durations: Float32Array): Float64Array {
  const profile = new Float64Array(12);
  for (let j = 0; j < durations.length; j++) {
    if (silent[j]) continue;
    let tn = 0;
    let bn = 0;
    for (let k = 0; k < 12; k++) {
      tn += treble[j * 12 + k];
      bn += bass[j * 12 + k];
    }
    for (let k = 0; k < 12; k++) {
      profile[k] += durations[j] * ((tn > 0 ? treble[j * 12 + k] / tn : 0) + 0.5 * (bn > 0 ? bass[j * 12 + k] / bn : 0));
    }
  }
  return profile;
}

/**
 * Key from the chroma profile. 'essentia': essentia Key (Temperley profiles, no polyphony model
 * since our chroma holds fundamentals) on the A-based profile; 'profile': Krumhansl-Kessler
 * correlation in JS (also the fallback). Not KeyExtractor: it would copy the whole song into WASM
 * and recompute HPCP for no gain.
 */
function keyFromChroma(essentia: EssentiaInstance, profile: Float64Array, method: 'essentia' | 'profile'): Key | null {
  if (method === 'essentia') {
    let vec: VectorFloat | null = null;
    try {
      const aBased = new Float32Array(12);
      for (let i = 0; i < 12; i++) aBased[i] = profile[(i + 9) % 12];
      vec = essentia.arrayToVector(aBased);
      const k = essentia.Key(vec, 4, 12, 'temperley', 0.6, false, false, false);
      const tonic = keyNameToPc(k.key);
      if (tonic !== null && k.strength > 0) {
        return { tonic, minor: k.scale === 'minor', strength: Math.min(1, Math.max(0, k.strength)) };
      }
    } catch {
      // Fall through to the JS estimator.
    } finally {
      vec?.delete();
    }
  }
  return keyFromProfile(profile);
}

/**
 * HPCP-based treble + bass chroma (C = 0) on 4096-sample frames, hop 2048, for comparing front ends:
 * treble = the legacy 12-bin HPCP (40-5000 Hz), bass = HPCP of the peaks below 250 Hz.
 */
function hpcpChroma(essentia: EssentiaInstance, x: Float32Array, progress: (f: number) => void) {
  const sr = ANALYSIS_SAMPLE_RATE;
  const nFrames = Math.floor(x.length / HOP_SIZE) + 1;
  const treble = new Float32Array(nFrames * 12);
  const bass = new Float32Array(nFrames * 12);
  const rms = new Float32Array(nFrames);
  const buf = new Float32Array(FRAME_SIZE);
  const half = FRAME_SIZE / 2;
  for (let i = 0; i < nFrames; i++) {
    const s = i * HOP_SIZE - half;
    const a = Math.max(0, s);
    const b = Math.min(x.length, s + FRAME_SIZE);
    buf.fill(0);
    if (b > a) buf.set(x.subarray(a, b), a - s);
    let e = 0;
    for (let k = half - HOP_SIZE / 2; k < half + HOP_SIZE / 2; k++) e += buf[k] * buf[k];
    rms[i] = Math.sqrt(e / HOP_SIZE);
    const frame = essentia.arrayToVector(buf);
    const w = essentia.Windowing(frame, true, FRAME_SIZE, 'blackmanharris62');
    const sp = essentia.Spectrum(w.frame);
    const pk = essentia.SpectralPeaks(sp.spectrum, 0.00001, 5000, 100, 40, 'magnitude', sr);
    const h = essentia.HPCP(pk.frequencies, pk.magnitudes, true, 500, 8, 5000, false, 40, true, 'unitMax', 440, sr, 12, 'squaredCosine', 1);
    const hb = essentia.HPCP(pk.frequencies, pk.magnitudes, false, 500, 0, 250, false, 40, false, 'unitMax', 440, sr, 12, 'squaredCosine', 1);
    for (let k = 0; k < 12; k++) {
      // HPCP bin 0 = A (pitch class 9).
      treble[i * 12 + ((k + 9) % 12)] = h.hpcp.get(k);
      bass[i * 12 + ((k + 9) % 12)] = hb.hpcp.get(k);
    }
    frame.delete();
    w.frame.delete();
    sp.spectrum.delete();
    pk.frequencies.delete();
    pk.magnitudes.delete();
    h.hpcp.delete();
    hb.hpcp.delete();
    if (i % 256 === 0) progress(i / nFrames);
  }
  return { treble, bass, rms, hopSize: HOP_SIZE };
}

/** Convert beats tracked on audio slowed to song tempo back to seconds of the input audio. */
function scaleBeat(beat: BeatInfo, timeScale: number): BeatInfo {
  if (timeScale === 1) return beat;
  return { bpm: beat.bpm * timeScale, beats: beat.beats.map((t) => t / timeScale), confidence: beat.confidence };
}

/* ------------------------------------------------------------------------------------------ */

function detectBeats(essentia: EssentiaInstance, x: Float32Array, progress: (f: number) => void): BeatInfo {
  const sr = ANALYSIS_SAMPLE_RATE;
  const len = x.length;
  const duration = len / sr;
  const chunk = BEAT_CHUNK_SECONDS * sr;
  const overlap = BEAT_OVERLAP_SECONDS * sr;
  const minTail = BEAT_MIN_TAIL_SECONDS * sr;

  const beats: number[] = [];
  let bpmWeighted = 0;
  let confWeighted = 0;
  let weight = 0;

  progress(0);
  for (let start = 0; start < len; ) {
    let stop = Math.min(len, start + chunk);
    if (len - stop < minTail) stop = len;
    const keepFrom = start === 0 ? 0 : (start + overlap / 2) / sr;
    const keepTo = stop === len ? Infinity : (stop - overlap / 2) / sr;
    const offset = start / sr;

    let vec: VectorFloat | null = null;
    try {
      vec = essentia.arrayToVector(x.subarray(start, stop));
      const r = essentia.RhythmExtractor2013(vec);
      const ticks = r.ticks;
      for (let i = 0; i < ticks.size(); i++) {
        const t = ticks.get(i) + offset;
        if (t >= keepFrom && t < keepTo) beats.push(t);
      }
      const w = (stop - start) / sr;
      if (r.bpm > 0 && Number.isFinite(r.bpm)) {
        bpmWeighted += r.bpm * w;
        confWeighted += Math.max(0, r.confidence) * w;
        weight += w;
      }
      ticks.delete();
      r.estimates?.delete();
      r.bpmIntervals?.delete();
    } catch {
      // Too short or degenerate chunk: contributes no beats.
    } finally {
      vec?.delete();
    }
    progress(stop / len);
    if (stop >= len) break;
    start = stop - overlap;
  }

  if (weight === 0 || beats.length < 2) return fallbackBeats(duration);

  beats.sort((a, b) => a - b);
  // Remove near-duplicates introduced at chunk seams.
  const ibi = medianInterval(beats);
  const clean: number[] = [];
  for (const t of beats) {
    if (clean.length === 0 || t - clean[clean.length - 1] > 0.4 * ibi) clean.push(t);
  }
  return {
    bpm: bpmWeighted / weight,
    beats: clean,
    confidence: Math.min(1, confWeighted / weight / RHYTHM_CONFIDENCE_MAX),
  };
}

function fallbackBeats(duration: number): BeatInfo {
  const step = 60 / FALLBACK_BPM;
  const beats: number[] = [];
  for (let t = 0; t < duration; t += step) beats.push(t);
  return { bpm: FALLBACK_BPM, beats, confidence: 0 };
}

function detectChordFrames(
  essentia: EssentiaInstance,
  EssentiaWASM: EssentiaWASMModule,
  x: Float32Array,
  windowSeconds: number,
  report: (stage: AnalysisProgress['stage'], f: number) => void,
): { labels: ChordLabel[]; strengths: Float32Array; hpcp: Float32Array } {
  const sr = ANALYSIS_SAMPLE_RATE;
  const nFrames = Math.floor(x.length / HOP_SIZE) + 1;
  const rms = new Float32Array(nFrames);
  const hpcp = new Float32Array(nFrames * 12);
  const buf = new Float32Array(FRAME_SIZE);
  const pcp = new EssentiaWASM.VectorVectorFloat();
  const half = FRAME_SIZE / 2;

  try {
    report('chroma', 0);
    const progressEvery = Math.max(1, Math.floor(nFrames / 100));
    for (let i = 0; i < nFrames; i++) {
      // Frame i is centred on sample i*HOP_SIZE, zero-padded at the edges.
      const s = i * HOP_SIZE - half;
      const a = Math.max(0, s);
      const b = Math.min(x.length, s + FRAME_SIZE);
      buf.fill(0);
      if (b > a) buf.set(x.subarray(a, b), a - s);
      let e = 0;
      for (let k = 0; k < FRAME_SIZE; k++) e += buf[k] * buf[k];
      rms[i] = Math.sqrt(e / FRAME_SIZE);

      const frame = essentia.arrayToVector(buf);
      const w = essentia.Windowing(frame, true, FRAME_SIZE, 'blackmanharris62');
      const sp = essentia.Spectrum(w.frame);
      const pk = essentia.SpectralPeaks(sp.spectrum, 0.00001, 5000, 100, 40, 'magnitude', sr);
      const h = essentia.HPCP(
        pk.frequencies, pk.magnitudes, true, 500, 8, 5000, false, 40, true, 'unitMax', 440, sr, 12,
        'squaredCosine', 1,
      );
      pcp.push_back(h.hpcp);
      for (let k = 0; k < 12; k++) hpcp[i * 12 + k] = h.hpcp.get(k);
      frame.delete();
      w.frame.delete();
      sp.spectrum.delete();
      pk.frequencies.delete();
      pk.magnitudes.delete();
      h.hpcp.delete();
      if (i % progressEvery === 0) report('chroma', i / nFrames);
    }
    report('chroma', 1);

    report('chords', 0);
    const cd = essentia.ChordsDetection(pcp, HOP_SIZE, sr, windowSeconds);
    const n = Math.min(nFrames, cd.chords.size());
    const labels: ChordLabel[] = new Array(n);
    const strengths = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      labels[i] = toSharpLabel(cd.chords.get(i));
      strengths[i] = cd.strength.get(i);
    }
    cd.chords.delete();
    cd.strength.delete();

    const gate = Math.max(SILENCE_ABS_RMS, SILENCE_REL_RMS * percentile(rms, 0.95));
    for (let i = 0; i < n; i++) {
      if (rms[i] < gate) {
        labels[i] = NO_CHORD;
        strengths[i] = 0;
      }
    }
    report('chords', 0.5);
    return { labels, strengths, hpcp };
  } finally {
    pcp.delete();
  }
}

const FLAT_TO_SHARP: Record<string, string> = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#', Cb: 'B', Fb: 'E' };

/**
 * essentia's ChordsDetection names some roots with flats ("Bb", "Eb", "Ab") despite its docs;
 * the app contract is sharps only.
 */
export function toSharpLabel(label: string): ChordLabel {
  const m = /^([A-G]b)(.*)$/.exec(label);
  return m ? FLAT_TO_SHARP[m[1]] + m[2] : label;
}

function percentile(values: Float32Array, p: number): number {
  if (values.length === 0) return 0;
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
}

function makeReporter(onProgress?: ProgressCallback) {
  let last = -1;
  let lastStage = '';
  return (stage: AnalysisProgress['stage'], fraction: number): void => {
    if (!onProgress) return;
    const f = Math.min(1, Math.max(0, fraction));
    const overall = stage === 'done' ? 1 : STAGE_SPAN[stage][0] + (STAGE_SPAN[stage][1] - STAGE_SPAN[stage][0]) * f;
    const p = Math.max(last, overall);
    // Throttle: emit on stage change or at least 0.5% of movement.
    if (stage !== lastStage || p - last >= 0.005 || stage === 'done') {
      last = p;
      lastStage = stage;
      onProgress({ stage, progress: p });
    }
  };
}
