/**
 * Chord + beat analysis with essentia.js. Pure and synchronous: give it an Essentia instance,
 * the WASM module and mono samples; get a `Chart`. Runs unchanged in Node (tests) and in the
 * analysis Web Worker.
 *
 * Pipeline (44.1 kHz mono):
 *  1. Resample to 44100 Hz if needed (windowed sinc).
 *  2. Beats: RhythmExtractor2013 (multifeature), run on <=120 s chunks with 10 s overlap and
 *     stitched, so WASM heap stays bounded for long songs (the Emscripten heap never shrinks).
 *  3. Chroma: 4096-sample frames, hop 2048, centred on i*hop (like FrameGenerator); framing is
 *     done in JS so the whole song is never copied into WASM at once. Blackman-Harris 62 window ->
 *     Spectrum -> SpectralPeaks -> 12-bin HPCP. Every WASM vector is deleted after use.
 *  4. Chords: ChordsDetection over the HPCP sequence (0.75 s averaging window) -> one major/minor
 *     triad label per frame (flat names such as "Bb" normalised to sharps). Frames quieter than -40 dB relative to the loud parts (or -60 dBFS
 *     absolute) are relabelled "N".
 *  5. Segments: merge runs, absorb blips < 0.35 s, re-place each chord->chord boundary using the
 *     unsmoothed per-frame chroma (see refine.ts; undoes the window's smearing), and snap boundaries to the nearest beat (within
 *     min(0.25 s, 35% of a beat)) when beat confidence is decent.
 *  6. Levels: beginner / advanced / pro chord lists + strum targets (see difficulty.ts).
 *
 * Why frame-based ChordsDetection + snapping rather than ChordsDetectionBeats: ChordsDetectionBeats
 * forces every boundary onto a tracked beat and degrades badly when beat tracking is off (rubato,
 * no drums, half/double tempo). Frame-level detection stays correct in those cases, and snapping
 * still gives on-beat boundaries when the tracker is confident.
 */
import type { AnalysisProgress, BeatInfo, Chart, ChordLabel } from '../types';
import type { EssentiaInstance, EssentiaWASMModule, VectorFloat } from './essentiaTypes';
import { resample } from './resample';
import { buildAllLevels } from './difficulty';
import { refineBoundaries } from './refine';
import { NO_CHORD, framesToEvents, medianInterval } from './segments';

export const ANALYSIS_VERSION = 1;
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
/** Snap chord boundaries to beats when normalised confidence is at least this (~1.6 raw). */
export const SNAP_MIN_CONFIDENCE = 0.3;
/** Fallback tempo when beat tracking fails (beats are then synthetic and confidence is 0). */
const FALLBACK_BPM = 120;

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
  if (!(sampleRate > 0)) throw new RangeError(`Invalid sample rate: ${sampleRate}`);
  const duration = samples.length / sampleRate;
  const report = makeReporter(onProgress);

  report('decode', 0);
  const x = sampleRate === ANALYSIS_SAMPLE_RATE ? samples : resample(samples, sampleRate, ANALYSIS_SAMPLE_RATE);
  report('decode', 1);

  if (x.length < FRAME_SIZE) {
    const beat = fallbackBeats(duration);
    report('done', 1);
    return { chords: [], beat, duration, levels: buildAllLevels([], beat, duration), version: ANALYSIS_VERSION };
  }

  const beat = detectBeats(essentia, x, (f) => report('beats', f));
  const { labels, strengths, hpcp } = detectChordFrames(
    essentia,
    EssentiaWASM,
    x,
    options.chordWindowSeconds ?? CHORD_WINDOW_SECONDS,
    report,
  );

  const hop = HOP_SIZE / ANALYSIS_SAMPLE_RATE;
  const snap = (options.snapToBeats ?? true) && beat.confidence >= SNAP_MIN_CONFIDENCE;
  const chords = framesToEvents(labels, strengths, hop, {
    minDuration: MIN_CHORD_SECONDS,
    duration,
    beats: snap ? beat.beats : undefined,
    refine: options.refineBoundaries === false ? undefined : (evs) => refineBoundaries(evs, hpcp, hop),
  });
  const levels = buildAllLevels(chords, beat, duration);
  report('done', 1);
  return { chords, beat, duration, levels, version: ANALYSIS_VERSION };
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
