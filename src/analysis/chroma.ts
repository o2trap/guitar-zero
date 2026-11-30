/**
 * Tuned, harmonic-emphasised treble + bass chroma in the style of Mauch's NNLS Chroma (the front
 * end of Chordino), computed in plain JS on top of essentia's FFT.
 *
 * Why not essentia's own LogSpectrum + NNLSChroma: in essentia.js 0.1.3 every call re-creates the
 * algorithm, and LogSpectrum rebuilds its kernel each time (~80 ms per 16384-sample frame, i.e.
 * ~100 s per minute of audio), and NNLSChroma with useNNLS=true returns all-zero chroma. The maths is
 * small, so it is reimplemented here with the same structure and constants:
 *
 *  1. Frames of FRAME_SIZE (16384) samples, Hann window, magnitude spectrum (essentia Spectrum).
 *  2. Log-frequency spectrum: 3 bins per semitone from MIDI 20 to 104 (bin b <-> MIDI 20 + b/3),
 *     by integrating the linearly-interpolated magnitude spectrum against a raised-cosine pitch
 *     kernel (one precomputed sparse matrix per frame size / sample rate).
 *  3. Optional harmonic/percussive separation on that spectrogram (median filter across time vs
 *     across frequency, soft mask): sustained partials kept, drum hits and broadband onsets damped.
 *  4. Global tuning from the phase of the energy distribution over the 3 bins of each semitone
 *     (same estimator as NNLS Chroma's `meanTuning`), e.g. -0.35 semitones for a band tuned 35
 *     cents flat. Every later stage reads the spectrum shifted by that amount.
 *  5. Optional spectral whitening (off by default: it cost accuracy on dense voicings): subtract the
 *     running mean and divide by the running standard deviation over one octave of log bins.
 *  6. Semitone spectrum (84 notes, MIDI 21..104) and, optionally, approximate note transcription
 *     by non-negative least squares against a dictionary of harmonic note profiles (partial h has
 *     amplitude SPECTRAL_SHAPE^(h-1)), solved with multiplicative updates. This moves harmonic energy
 *     back to its fundamental (a C note no longer reads as C + G + E).
 *  7. Treble chroma (mid-range window) and bass chroma (low-range window), 12 bins each, C = 0.
 *
 * All buffers are plain typed arrays; WASM vectors are deleted right after each frame, so memory is
 * bounded by the log spectrogram (256 floats per frame: ~4 MB for a 6-minute song at hop 4096,
 * plus the same again transiently for the HPSS median).
 */
import type { EssentiaInstance } from './essentiaTypes';

export const CHROMA_FRAME_SIZE = 16384;
/** Log-frequency bins: 3 per semitone over MIDI 20..104 (+1). */
export const BINS_PER_SEMITONE = 3;
const MIN_MIDI = 20;
export const N_LOG_BINS = 256;
/** Semitone spectrum: MIDI 21..104. */
export const N_SEMITONES = 84;
const SEMITONE_MIDI0 = 21;
/** NNLS note dictionary: amplitude of partial h is SPECTRAL_SHAPE^(h-1) (NNLS Chroma default). */
const SPECTRAL_SHAPE = 0.7;
const N_PARTIALS = 20;
const NNLS_ITERATIONS = 40;

export interface ChromaOptions {
  /** Hop between frames in samples. Default 4096 (same accuracy as 2048 on the eval suite, half the FFT cost). */
  hopSize?: number;
  /** Harmonic/percussive separation before chroma. Default true. */
  hpss?: boolean;
  /** NNLS note transcription (else linear semitone mapping). Default true. */
  nnls?: boolean;
  /** Spectral whitening strength 0..1. Default 0 (off: it lost 6 points of 7th-chord accuracy on the eval suite, dense voicings get flattened). */
  whitening?: number;
  /** Whitening running-window radius in semitones. Default 6. */
  whiteningRadius?: number;
  /** Estimate and correct global tuning. Default true. */
  tuning?: boolean;
  /** HPSS median-filter radius in seconds of audio (time direction). Default 0.4. */
  hpssSeconds?: number;
}

export interface ChromaResult {
  /** Number of frames; frame i is centred on sample i * hopSize. */
  nFrames: number;
  hopSize: number;
  sampleRate: number;
  /** nFrames x 12 treble chroma (C = 0), non-negative. */
  treble: Float32Array;
  /** nFrames x 12 bass chroma (C = 0), non-negative. */
  bass: Float32Array;
  /** Per-frame RMS of the raw (unwindowed) frame. */
  rms: Float32Array;
  /** Estimated global tuning in semitones relative to A440, in [-0.5, 0.5). */
  tuningSemitones: number;
}

/* --------------------------------- log-frequency kernel --------------------------------- */

interface Kernel {
  /** CSR-like: for each log bin, entries [start[b], start[b+1]) of (fftBin, weight). */
  start: Int32Array;
  fftBin: Int32Array;
  weight: Float32Array;
  maxFftBin: number;
}

const kernelCache = new Map<string, Kernel>();

const midiToHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

function logFreqKernel(frameSize: number, sampleRate: number): Kernel {
  const key = `${frameSize}@${sampleRate}`;
  const cached = kernelCache.get(key);
  if (cached) return cached;
  const df = sampleRate / frameSize;
  const nFft = frameSize / 2 + 1;
  const fMax = midiToHz(MIN_MIDI + (N_LOG_BINS + 1) / BINS_PER_SEMITONE);
  const maxFftBin = Math.min(nFft - 2, Math.ceil(fMax / df) + 2);
  // Dense accumulation per log bin into a map fftBin -> weight, via an oversampled frequency grid.
  const OVERSAMPLE = 16;
  const acc: Array<Map<number, number>> = Array.from({ length: N_LOG_BINS }, () => new Map());
  const halfWidth = 1; // kernel half-width in log bins (raised cosine over +-1 bin)
  for (let j = 0; j < maxFftBin * OVERSAMPLE; j++) {
    const fb = j / OVERSAMPLE; // fractional FFT bin
    const f = fb * df;
    if (f <= 0) continue;
    const pos = (12 * Math.log2(f / 440) + 69 - MIN_MIDI) * BINS_PER_SEMITONE; // fractional log bin
    const b0 = Math.ceil(pos - halfWidth);
    const b1 = Math.floor(pos + halfWidth);
    const k = Math.floor(fb);
    const u = fb - k;
    for (let b = Math.max(0, b0); b <= Math.min(N_LOG_BINS - 1, b1); b++) {
      const w = (0.5 + 0.5 * Math.cos((Math.PI * (pos - b)) / halfWidth)) / OVERSAMPLE;
      if (w <= 0) continue;
      const m = acc[b];
      m.set(k, (m.get(k) ?? 0) + w * (1 - u));
      if (u > 0) m.set(k + 1, (m.get(k + 1) ?? 0) + w * u);
    }
  }
  let total = 0;
  for (const m of acc) total += m.size;
  const start = new Int32Array(N_LOG_BINS + 1);
  const fftBin = new Int32Array(total);
  const weight = new Float32Array(total);
  let p = 0;
  acc.forEach((m, b) => {
    start[b] = p;
    for (const [k, w] of m) {
      fftBin[p] = k;
      weight[p] = w;
      p++;
    }
  });
  start[N_LOG_BINS] = p;
  const kernel = { start, fftBin, weight, maxFftBin };
  kernelCache.set(key, kernel);
  return kernel;
}

/* ------------------------------------ NNLS dictionary ----------------------------------- */

interface Dictionary {
  /** For note n: partial semitone offsets and amplitudes (within range). */
  offsets: Int32Array[];
  amps: Float32Array[];
}

let dictionary: Dictionary | null = null;

function noteDictionary(): Dictionary {
  if (dictionary) return dictionary;
  const offsets: Int32Array[] = [];
  const amps: Float32Array[] = [];
  for (let n = 0; n < N_SEMITONES; n++) {
    const o: number[] = [];
    const a: number[] = [];
    let norm = 0;
    for (let h = 1; h <= N_PARTIALS; h++) {
      const off = Math.round(12 * Math.log2(h));
      if (n + off >= N_SEMITONES) break;
      const amp = Math.pow(SPECTRAL_SHAPE, h - 1);
      const idx = o.indexOf(off);
      if (idx >= 0) a[idx] += amp;
      else {
        o.push(off);
        a.push(amp);
      }
      norm += amp * amp;
    }
    const s = 1 / Math.sqrt(norm);
    offsets.push(Int32Array.from(o));
    amps.push(Float32Array.from(a, (v) => v * s));
  }
  dictionary = { offsets, amps };
  return dictionary;
}

/** Approximate NNLS (multiplicative updates): find h >= 0 minimising |v - W h|^2. */
function nnlsTranscribe(v: Float32Array, out: Float32Array, scratchWh: Float32Array): void {
  const { offsets, amps } = noteDictionary();
  const N = N_SEMITONES;
  // Wt v (numerator, constant), initial h = Wt v.
  const wtv = new Float32Array(N);
  let any = false;
  for (let n = 0; n < N; n++) {
    let s = 0;
    const o = offsets[n];
    const a = amps[n];
    for (let i = 0; i < o.length; i++) s += a[i] * v[n + o[i]];
    wtv[n] = s;
    out[n] = s;
    if (s > 0) any = true;
  }
  if (!any) return;
  for (let it = 0; it < NNLS_ITERATIONS; it++) {
    scratchWh.fill(0);
    for (let n = 0; n < N; n++) {
      const h = out[n];
      if (h <= 0) continue;
      const o = offsets[n];
      const a = amps[n];
      for (let i = 0; i < o.length; i++) scratchWh[n + o[i]] += a[i] * h;
    }
    for (let n = 0; n < N; n++) {
      if (out[n] <= 0) continue;
      let d = 0;
      const o = offsets[n];
      const a = amps[n];
      for (let i = 0; i < o.length; i++) d += a[i] * scratchWh[n + o[i]];
      out[n] *= wtv[n] / (d + 1e-9);
    }
  }
}

/* ---------------------------------------- windows --------------------------------------- */

/** Weight of semitone s (MIDI 21 + s) in the treble / bass chroma. */
function chromaWindows(): { treble: Float32Array; bass: Float32Array } {
  const treble = new Float32Array(N_SEMITONES);
  const bass = new Float32Array(N_SEMITONES);
  const ramp = (x: number, a: number, b: number) => (x <= a ? 0 : x >= b ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * (x - a)) / (b - a)));
  for (let s = 0; s < N_SEMITONES; s++) {
    const m = SEMITONE_MIDI0 + s;
    treble[s] = ramp(m, 43, 55) * (1 - ramp(m, 79, 96));
    bass[s] = ramp(m, 26, 33) * (1 - ramp(m, 50, 60));
  }
  return { treble, bass };
}

/* ----------------------------------------- HPSS ----------------------------------------- */

/** Median of `n` values in `a` (partially sorts `a`). */
function medianInPlace(a: Float32Array, n: number): number {
  // Insertion sort is fastest for the small kernels used here.
  for (let i = 1; i < n; i++) {
    const v = a[i];
    let j = i - 1;
    while (j >= 0 && a[j] > v) {
      a[j + 1] = a[j];
      j--;
    }
    a[j + 1] = v;
  }
  return a[n >> 1];
}

/**
 * Soft-mask harmonic/percussive separation on a (frames x bins) magnitude spectrogram, in place:
 * S <- S * H^2 / (H^2 + P^2), H = median over +-`halfT` frames, P = median over +-`halfF` bins.
 */
export function hpssInPlace(S: Float32Array, nFrames: number, nBins: number, halfT: number, halfF: number): void {
  const H = new Float32Array(nFrames * nBins);
  const buf = new Float32Array(Math.max(2 * halfT + 1, 2 * halfF + 1));
  for (let b = 0; b < nBins; b++) {
    for (let t = 0; t < nFrames; t++) {
      const t0 = Math.max(0, t - halfT);
      const t1 = Math.min(nFrames - 1, t + halfT);
      let n = 0;
      for (let k = t0; k <= t1; k++) buf[n++] = S[k * nBins + b];
      H[t * nBins + b] = medianInPlace(buf, n);
    }
  }
  for (let t = 0; t < nFrames; t++) {
    const row = t * nBins;
    for (let b = 0; b < nBins; b++) {
      const b0 = Math.max(0, b - halfF);
      const b1 = Math.min(nBins - 1, b + halfF);
      let n = 0;
      for (let k = b0; k <= b1; k++) buf[n++] = S[row + k];
      const p = medianInPlace(buf, n);
      const h = H[row + b];
      const h2 = h * h;
      const den = h2 + p * p;
      S[row + b] = den > 0 ? (S[row + b] * h2) / den : 0;
    }
  }
}

/* ---------------------------------------- main ------------------------------------------ */

/**
 * Compute treble + bass chroma for mono samples at `sampleRate`. `progress` receives 0..1.
 * Frame i is centred on sample i * hop (zero-padded at the edges), like the HPCP path.
 */
export function computeChroma(
  essentia: EssentiaInstance,
  x: Float32Array,
  sampleRate: number,
  options: ChromaOptions = {},
  progress?: (f: number) => void,
): ChromaResult {
  const N = CHROMA_FRAME_SIZE;
  const hop = options.hopSize ?? 4096;
  const nFrames = Math.floor(x.length / hop) + 1;
  const kernel = logFreqKernel(N, sampleRate);
  const hann = new Float32Array(N);
  for (let i = 0; i < N; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);

  const logSpec = new Float32Array(nFrames * N_LOG_BINS);
  const rms = new Float32Array(nFrames);
  const buf = new Float32Array(N);
  const half = N / 2;
  // RMS over the central HOP-sized region (closer to what the listener hears at that instant).
  const rmsHalf = Math.max(1024, hop) / 2;
  const progressEvery = Math.max(1, Math.floor(nFrames / 50));

  for (let i = 0; i < nFrames; i++) {
    const s = i * hop - half;
    const a = Math.max(0, s);
    const b = Math.min(x.length, s + N);
    buf.fill(0);
    if (b > a) buf.set(x.subarray(a, b), a - s);
    let e = 0;
    let cnt = 0;
    for (let k = half - rmsHalf; k < half + rmsHalf; k++) {
      e += buf[k] * buf[k];
      cnt++;
    }
    rms[i] = Math.sqrt(e / cnt);
    if (e === 0) continue;
    for (let k = 0; k < N; k++) buf[k] *= hann[k];
    const frame = essentia.arrayToVector(buf);
    let spectrum: Float32Array;
    try {
      const sp = essentia.Spectrum(frame, N);
      try {
        spectrum = essentia.vectorToArray(sp.spectrum);
      } finally {
        sp.spectrum.delete();
      }
    } finally {
      frame.delete();
    }
    const row = i * N_LOG_BINS;
    const { start, fftBin, weight } = kernel;
    for (let lb = 0; lb < N_LOG_BINS; lb++) {
      let v = 0;
      for (let p = start[lb]; p < start[lb + 1]; p++) v += weight[p] * spectrum[fftBin[p]];
      logSpec[row + lb] = v;
    }
    if (progress && i % progressEvery === 0) progress((0.8 * i) / nFrames);
  }

  // 3. Harmonic emphasis.
  if (options.hpss ?? true) {
    // ~0.4 s each side in time, ~2 semitones each side in frequency.
    const halfT = Math.max(2, Math.round(((options.hpssSeconds ?? 0.4) * sampleRate) / hop));
    hpssInPlace(logSpec, nFrames, N_LOG_BINS, halfT, 6);
  }
  progress?.(0.88);

  // 4. Global tuning (NNLS Chroma estimator) over MIDI ~45..86 where bins resolve partials.
  let tuning = 0;
  if (options.tuning ?? true) {
    const lo = (45 - MIN_MIDI) * BINS_PER_SEMITONE;
    const hi = (86 - MIN_MIDI) * BINS_PER_SEMITONE;
    let re = 0;
    let im = 0;
    for (let i = 0; i < nFrames; i++) {
      const row = i * N_LOG_BINS;
      for (let lb = lo; lb < hi; lb++) {
        const v = logSpec[row + lb];
        const ph = (2 * Math.PI * (lb % BINS_PER_SEMITONE)) / BINS_PER_SEMITONE;
        re += v * Math.cos(ph);
        im += v * Math.sin(ph);
      }
    }
    if (re !== 0 || im !== 0) tuning = Math.atan2(im, re) / (2 * Math.PI); // fraction of a semitone
    // A partial at MIDI m sits at log bin 3(m - 20): bin phase 0 = in tune; 1/3 bin = +1/3 semitone.
    tuning = ((tuning + 0.5) % 1 + 1) % 1 - 0.5;
  }

  // 5-7. Per frame: tuned semitone spectrum (whitened), NNLS, chroma.
  const whitening = options.whitening ?? 0;
  const useNnls = options.nnls ?? true;
  const { treble: tw, bass: bw } = chromaWindows();
  const treble = new Float32Array(nFrames * 12);
  const bassC = new Float32Array(nFrames * 12);
  const tuned = new Float32Array(N_LOG_BINS);
  const white = new Float32Array(N_LOG_BINS);
  const semis = new Float32Array(N_SEMITONES);
  const notes = new Float32Array(N_SEMITONES);
  const scratch = new Float32Array(N_SEMITONES);
  const shift = tuning * BINS_PER_SEMITONE; // in log bins
  const win = Math.round(BINS_PER_SEMITONE * (options.whiteningRadius ?? 6)); // running window radius in log bins
  const pcOf = (s: number) => (SEMITONE_MIDI0 + s) % 12;
  const cs = new Float64Array(N_LOG_BINS + 1);
  const cs2 = new Float64Array(N_LOG_BINS + 1);

  for (let i = 0; i < nFrames; i++) {
    const row = i * N_LOG_BINS;
    let energy = 0;
    // Shift by tuning (linear interpolation), so bin 3(m - 20) is exactly MIDI m.
    for (let lb = 0; lb < N_LOG_BINS; lb++) {
      const p = lb + shift;
      const k = Math.floor(p);
      const u = p - k;
      const a = k >= 0 && k < N_LOG_BINS ? logSpec[row + k] : 0;
      const c = k + 1 >= 0 && k + 1 < N_LOG_BINS ? logSpec[row + k + 1] : 0;
      tuned[lb] = a * (1 - u) + c * u;
      energy += tuned[lb];
    }
    if (energy <= 0) continue;
    if (whitening > 0) {
      // Running mean / std over +-half an octave (prefix sums).
      for (let lb = 0; lb < N_LOG_BINS; lb++) {
        cs[lb + 1] = cs[lb] + tuned[lb];
        cs2[lb + 1] = cs2[lb] + tuned[lb] * tuned[lb];
      }
      for (let lb = 0; lb < N_LOG_BINS; lb++) {
        const a = Math.max(0, lb - win);
        const b = Math.min(N_LOG_BINS, lb + win + 1);
        const n = b - a;
        const mean = (cs[b] - cs[a]) / n;
        const varr = Math.max(0, (cs2[b] - cs2[a]) / n - mean * mean);
        const sd = Math.sqrt(varr);
        const v = tuned[lb] - mean;
        white[lb] = v > 0 && sd > 0 ? v / Math.pow(sd, whitening) : 0;
      }
    } else {
      white.set(tuned);
    }
    // Semitone s = MIDI 21 + s sits at log bin 3(s + 1); weights 1/4, 1/2, 1/4 around it.
    for (let s = 0; s < N_SEMITONES; s++) {
      const c = BINS_PER_SEMITONE * (s + 1);
      semis[s] = 0.5 * white[c] + 0.25 * (white[c - 1] + (c + 1 < N_LOG_BINS ? white[c + 1] : 0));
    }
    if (useNnls) nnlsTranscribe(semis, notes, scratch);
    else notes.set(semis);
    const o = i * 12;
    for (let s = 0; s < N_SEMITONES; s++) {
      const v = notes[s];
      if (v <= 0) continue;
      const pc = pcOf(s);
      treble[o + pc] += v * tw[s];
      bassC[o + pc] += v * bw[s];
    }
    if (progress && i % progressEvery === 0) progress(0.88 + (0.12 * i) / nFrames);
  }
  progress?.(1);
  return { nFrames, hopSize: hop, sampleRate, treble, bass: bassC, rms, tuningSemitones: tuning };
}
