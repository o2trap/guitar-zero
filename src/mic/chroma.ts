/**
 * Chroma (pitch-class profile) of one analysis window. Pure.
 *
 * Method: Hann window → radix-2 FFT magnitude → PROMINENT spectral peaks only (a peak must stand
 * `prominence`× above the median magnitude of its ±`neighbourhood` bins, so broadband noise and
 * pick scrape contribute ~nothing) → parabolic interpolation on log magnitude for the exact
 * frequency → each peak in [minHz, maxHz] adds `weight(f) · mag · tuning(f)` to its nearest
 * pitch class, where `tuning` is a Gaussian on the distance to the equal-tempered semitone (A4 =
 * 440) and `weight` rolls off above `rolloffHz` (high partials are mostly harmonics of lower
 * notes; the chord templates model the harmonics that remain).
 *
 * Window length matters: low E is 82 Hz and semitones there are ~5 Hz apart. The mic pipeline
 * feeds ~170 ms (8192 samples at 48 kHz → 5.9 Hz bins; interpolation recovers the frequency of
 * isolated partials to well under a semitone).
 */
import { getFFT, hann, nextPowerOfTwo } from './fft';

export interface ChromaOptions {
  minHz: number;
  maxHz: number;
  /** Above this, peak weight falls as rolloffHz / f. */
  rolloffHz: number;
  /** Peak must exceed `prominence` × local median magnitude. */
  prominence: number;
  /** Half-width, in bins of the UNPADDED window, of the local-median neighbourhood. */
  neighbourhood: number;
  /** Ignore peaks more than this many dB below the strongest peak in range. */
  floorDb: number;
  /** Std-dev, in semitones, of the tuning Gaussian. */
  tuningSigma: number;
  /** Upper limit of the "bass" chroma (lowest strings' fundamentals). */
  bassMaxHz: number;
  /**
   * 0..1 — how much to attenuate a peak that sits on the 3rd/5th/6th/7th harmonic of a lower
   * peak (those fold onto OTHER pitch classes: fifth, major third, minor seventh). Octave
   * harmonics fold onto their own pitch class and are left alone.
   */
  harmonicSuppression: number;
}

export const DEFAULT_CHROMA_OPTIONS: Readonly<ChromaOptions> = Object.freeze({
  minHz: 80,
  maxHz: 2000,
  rolloffHz: 600,
  prominence: 4,
  neighbourhood: 12,
  floorDb: 50,
  tuningSigma: 0.25,
  bassMaxHz: 200,
  harmonicSuppression: 0.7,
});

export interface ChromaAnalysis {
  /** 12 pitch classes, C = 0, max-normalised (all zeros when nothing tonal was found). */
  chroma: Float32Array;
  /** Same, only from peaks below `bassMaxHz` (max-normalised; zeros when none). */
  bass: Float32Array;
  /** 0..1: share of in-band spectral energy that sits in prominent peaks (noise ≈ 0, chord ≈ 0.5+). */
  tonalness: number;
  /** RMS of the (unwindowed) input. */
  rms: number;
}

const scratch = new Map<number, { mag: Float32Array; tmp: Float32Array }>();

function scratchFor(bins: number) {
  let s = scratch.get(bins);
  if (!s) {
    s = { mag: new Float32Array(bins), tmp: new Float32Array(bins) };
    scratch.set(bins, s);
  }
  return s;
}

function median(values: Float32Array, n: number): number {
  const a = Array.prototype.slice.call(values, 0, n) as number[];
  a.sort((x, y) => x - y);
  return a[n >> 1] ?? 0;
}

/** Full analysis (chroma + bass chroma + tonalness + rms). */
export function analyzeChroma(frame: Float32Array, sampleRate: number, options: Partial<ChromaOptions> = {}): ChromaAnalysis {
  const o = { ...DEFAULT_CHROMA_OPTIONS, ...options };
  const chroma = new Float32Array(12);
  const bass = new Float32Array(12);
  const len = frame.length;
  let ss = 0;
  for (let i = 0; i < len; i++) ss += frame[i] * frame[i];
  const rms = len > 0 ? Math.sqrt(ss / len) : 0;
  if (len < 64 || rms === 0) return { chroma, bass, tonalness: 0, rms };

  const n = Math.max(1024, nextPowerOfTwo(len));
  const fft = getFFT(n);
  const bins = n / 2 + 1;
  const { mag, tmp } = scratchFor(bins);
  fft.magnitude(frame, hann(len), mag);
  const binHz = sampleRate / n;
  const kMin = Math.max(2, Math.floor(o.minHz / binHz) - 1);
  const kMax = Math.min(bins - 3, Math.ceil(o.maxHz / binHz) + 1);
  if (kMax <= kMin + 2) return { chroma, bass, tonalness: 0, rms };

  let maxMag = 0;
  let bandEnergy = 0;
  for (let k = kMin; k <= kMax; k++) {
    if (mag[k] > maxMag) maxMag = mag[k];
    bandEnergy += mag[k] * mag[k];
  }
  if (maxMag <= 0) return { chroma, bass, tonalness: 0, rms };
  const floor = maxMag * Math.pow(10, -o.floorDb / 20);
  // The neighbourhood is defined for an unpadded window; zero-padding widens every peak in FFT
  // bins by n / len, so widen the neighbourhood with it (else a peak's own lobe fills its median).
  const H = Math.max(2, Math.round((o.neighbourhood * n) / len));

  let peakEnergy = 0;
  const pf: number[] = [];
  const pmags: number[] = [];
  for (let k = kMin; k <= kMax; k++) {
    const m = mag[k];
    if (m < floor || m <= mag[k - 1] || m < mag[k + 1]) continue;
    const lo = Math.max(1, k - H);
    const hi = Math.min(bins - 1, k + H);
    let c = 0;
    for (let j = lo; j <= hi; j++) tmp[c++] = mag[j];
    const med = median(tmp, c);
    if (m < o.prominence * med) continue;
    // Parabolic interpolation on log magnitude.
    const a = Math.log(mag[k - 1] + 1e-12);
    const b = Math.log(m + 1e-12);
    const g = Math.log(mag[k + 1] + 1e-12);
    const den = a - 2 * b + g;
    const p = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - g)) / den)) : 0;
    const f = (k + p) * binHz;
    if (f < o.minHz || f > o.maxHz) continue;
    peakEnergy += mag[k - 1] * mag[k - 1] + m * m + mag[k + 1] * mag[k + 1];
    pf.push(f);
    pmags.push(Math.exp(b - 0.25 * (a - g) * p));
  }
  const keep = 1 - Math.min(1, Math.max(0, o.harmonicSuppression));
  for (let i = 0; i < pf.length; i++) {
    const f = pf[i];
    let w = f > o.rolloffHz ? o.rolloffHz / f : 1;
    if (keep < 1 && isNonOctaveHarmonic(f, pmags[i], pf, pmags, i)) w *= keep;
    const midi = 69 + 12 * Math.log2(f / 440);
    const nearest = Math.round(midi);
    const dev = midi - nearest;
    const tune = Math.exp(-0.5 * (dev / o.tuningSigma) * (dev / o.tuningSigma));
    const pc = ((nearest % 12) + 12) % 12;
    chroma[pc] += w * pmags[i] * tune;
    if (f <= o.bassMaxHz) bass[pc] += pmags[i] * tune;
  }
  normaliseMax(chroma);
  normaliseMax(bass);
  const tonalness = bandEnergy > 0 ? Math.min(1, peakEnergy / bandEnergy) : 0;
  return { chroma, bass, tonalness, rms };
}

const NON_OCTAVE_HARMONICS = [3, 5, 6, 7];
/** Max distance (in semitones) between a peak and h × a lower peak to call it a harmonic. */
const HARMONIC_TOL = 0.35;

/** True if peak `i` (frequency f) is the 3rd/5th/6th/7th harmonic of some lower peak that is not negligible. */
function isNonOctaveHarmonic(f: number, m: number, pf: number[], pm: number[], i: number): boolean {
  for (const h of NON_OCTAVE_HARMONICS) {
    const target = f / h;
    if (target < pf[0] * 0.98) break;
    for (let j = 0; j < i; j++) {
      if (pf[j] > target * 1.03) break;
      if (Math.abs(12 * Math.log2(pf[j] / target)) < HARMONIC_TOL && pm[j] >= 0.05 * m) return true;
    }
  }
  return false;
}

function normaliseMax(v: Float32Array): void {
  let m = 0;
  for (let i = 0; i < v.length; i++) if (v[i] > m) m = v[i];
  if (m > 0) for (let i = 0; i < v.length; i++) v[i] /= m;
}

/**
 * Chroma of `frame` (any length ≥ 64; zero-padded to a power of two): 12 pitch classes (C = 0),
 * 80 Hz–2 kHz, max-normalised to 1 (all zeros for silence / no tonal peaks).
 */
export function computeChroma(frame: Float32Array, sampleRate: number, options: Partial<ChromaOptions> = {}): Float32Array {
  return analyzeChroma(frame, sampleRate, options).chroma;
}
