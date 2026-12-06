/**
 * Strum onset detection. Pure; no allocation per frame after construction.
 *
 * 1. Spectral flux on log magnitude ("SuperFlux"-style): L = log(1 + γ·|X|) of a Hann-windowed
 *    frame, flux = mean over 60 Hz–10 kHz of max(0, L[k] − max(L_prev[k−1..k+1])). The max filter
 *    across neighbouring bins stops vibrato / slight pitch drift of ringing strings from looking
 *    like new energy; the log makes quiet and loud strums comparable.
 * 2. Adaptive threshold: thr = λ · median(flux over the last ~0.4 s) + δ + mask, where δ comes
 *    from the noise floor (set via `setNoiseFloor`, learned by `MicAnalyzer` in the first second)
 *    and mask = 0.15 · (last onset's peak flux) · exp(−Δt / 100 ms) keeps the ringing / room
 *    build-up after a hard strum from re-triggering.
 * 3. Peak picking with one frame of look-ahead: frame c is a candidate when flux[c] > thr,
 *    flux[c] ≥ flux[c−1] and flux[c] > flux[c+1], the frame's RMS is above the noise gate, and the
 *    previous onset is at least `refractoryMs` earlier (a down/up strum's strings arrive over
 *    10–40 ms, so 100 ms swallows the per-string attacks without merging 8th notes at 180 bpm).
 * 4. Sub-frame timing: within the samples around the peak frame (incl. ~35 ms look-back for slow
 *    strums whose first string was too quiet to trigger on its own) the first 0.7 ms block where
 *    the high-passed energy jumps ≥ `refineRatio`× over the preceding ~6 ms is taken as the attack.
 *    Pick attacks are broadband while ringing strings are low-passed, so this finds the first
 *    string of the strum even over a still-ringing previous chord. Fallback (no clear jump): an
 *    empirical position inside the peak frame.
 *
 * Times are whatever clock `frameTime` is in (AudioContext seconds in the app).
 */
import { FFT, hann } from './fft';

export interface Onset {
  /** Time of the attack, same clock as the pushed `frameTime` (AudioContext seconds). */
  time: number;
  /** Peak flux ÷ threshold at detection (≥ 1; ~1–3 soft, 5+ hard strum). */
  strength: number;
}

export interface OnsetOptions {
  sampleRate: number;
  /** Analysis frame length (power of two). Every pushed frame must have this length. */
  frameSize: number;
  /** Hop between pushed frames, samples (used for timing fallback and median length). */
  hopSize: number;
  refractoryMs: number;
  /** λ: multiplier on the running median. */
  thresholdMultiplier: number;
  /** δ minimum (absolute, in flux units). The noise floor can raise it. */
  minDelta: number;
  /** Length of the running-median history, seconds. */
  medianSeconds: number;
  /** γ in log(1 + γ·|X|); |X| is normalised so a full-scale sine peaks at ~1. */
  logGamma: number;
  /** Frame RMS must exceed noiseFloorRms × this to trigger. */
  gateFactor: number;
  /** Absolute RMS floor for the gate (digital silence still needs some signal). */
  minGateRms: number;
  /** Energy jump needed by the sub-frame refinement. */
  refineRatio: number;
  /** Seconds of look-back before the peak frame for the refinement. */
  refineLookback: number;
  /**
   * Post-onset masking: the threshold gets `maskGain × previous onset's peak flux`, decaying with
   * time constant `maskSeconds`. Ringing strings and the room build up for a while after a hard
   * strum; this keeps that from re-triggering just after the refractory period ends.
   */
  maskGain: number;
  maskSeconds: number;
}

export function defaultOnsetOptions(sampleRate: number): OnsetOptions {
  const frameSize = sampleRate > 60000 ? 2048 : 1024;
  return {
    sampleRate,
    frameSize,
    hopSize: frameSize / 4,
    refractoryMs: 100,
    thresholdMultiplier: 1.5,
    minDelta: 0.04,
    medianSeconds: 0.4,
    logGamma: 1000,
    gateFactor: 2.5,
    minGateRms: 0.0005,
    refineRatio: 2.5,
    refineLookback: 0.035,
    maskGain: 0.15,
    maskSeconds: 0.1,
  };
}

/** Ring buffer of recent samples addressed by absolute sample index. */
class SampleHistory {
  private readonly buf: Float32Array;
  private readonly mask: number;
  /** One past the highest absolute index written. */
  end = 0;

  constructor(sizePow2: number) {
    this.buf = new Float32Array(sizePow2);
    this.mask = sizePow2 - 1;
  }

  write(start: number, data: Float32Array): void {
    for (let i = 0; i < data.length; i++) this.buf[(start + i) & this.mask] = data[i];
    if (start + data.length > this.end) this.end = start + data.length;
  }

  /** Oldest absolute index still available. */
  get begin(): number {
    return Math.max(0, this.end - this.buf.length);
  }

  get(i: number): number {
    return this.buf[i & this.mask];
  }
}

export class OnsetDetector {
  readonly opts: OnsetOptions;
  private readonly fft: FFT;
  private readonly window: Float32Array;
  private readonly norm: number;
  private readonly kLo: number;
  private readonly kHi: number;
  private prevLog: Float32Array;
  private curLog: Float32Array;
  private hasPrev = false;
  private readonly hist: Float32Array;
  private histCount = 0;
  private histPos = 0;
  private readonly sortBuf: Float32Array;
  private readonly samples: SampleHistory;

  // Look-ahead state for the candidate frame (the previous push).
  private candFlux = 0;
  private candThr = Infinity;
  private candRms = 0;
  private candStart = 0;
  private prevFlux = 0;
  private hasCand = false;

  private lastOnset = -Infinity;
  private lastPeakFlux = 0;
  private noiseRms = 0;
  private noiseDelta = 0;
  /** While false, flux is computed (history fills) but nothing triggers. */
  enabled = true;

  constructor(options: Partial<OnsetOptions> & { sampleRate: number }) {
    this.opts = { ...defaultOnsetOptions(options.sampleRate), ...options };
    const n = this.opts.frameSize;
    this.fft = new FFT(n);
    this.window = hann(n);
    let ws = 0;
    for (let i = 0; i < n; i++) ws += this.window[i];
    this.norm = 2 / ws;
    const binHz = this.opts.sampleRate / n;
    this.kLo = Math.max(1, Math.round(60 / binHz));
    this.kHi = Math.min(n / 2, Math.round(Math.min(10000, this.opts.sampleRate / 2 - binHz) / binHz));
    this.prevLog = new Float32Array(n / 2 + 1);
    this.curLog = new Float32Array(n / 2 + 1);
    const histLen = Math.max(8, Math.round((this.opts.medianSeconds * this.opts.sampleRate) / this.opts.hopSize));
    this.hist = new Float32Array(histLen);
    this.sortBuf = new Float32Array(histLen);
    let ring = 1;
    while (ring < n * 2 + this.opts.refineLookback * this.opts.sampleRate + this.opts.hopSize * 4) ring <<= 1;
    this.samples = new SampleHistory(ring);
  }

  /** Noise-floor RMS (gate) and the typical flux of the background (raises δ). */
  setNoiseFloor(rms: number, fluxLevel = 0): void {
    this.noiseRms = Math.max(0, rms);
    this.noiseDelta = Math.max(0, fluxLevel);
  }

  get noiseFloor(): number {
    return this.noiseRms;
  }

  /** Current δ (flux units). */
  get delta(): number {
    return Math.max(this.opts.minDelta, this.noiseDelta);
  }

  /** Forget spectral/peak state (e.g. after a gap in the input). Keeps the noise floor. */
  reset(): void {
    this.hasPrev = false;
    this.hasCand = false;
    this.histCount = 0;
    this.histPos = 0;
    this.prevFlux = 0;
    this.lastOnset = -Infinity;
    this.lastPeakFlux = 0;
  }

  /** Flux of the most recent push (for noise-floor learning / debugging). */
  lastFlux = 0;
  /** RMS of the most recent frame. */
  lastRms = 0;

  /**
   * Push the next analysis frame (length `frameSize`; consecutive frames `hopSize` apart).
   * `frameTime` = time of `frame[0]`. Returns an onset (for the PREVIOUS frame — one frame of
   * look-ahead) or null.
   */
  push(frame: Float32Array, frameTime: number): Onset | null {
    const o = this.opts;
    const n = o.frameSize;
    if (frame.length !== n) throw new Error(`OnsetDetector: frame length ${frame.length} ≠ ${n}`);
    const startIdx = Math.round(frameTime * o.sampleRate);
    this.samples.write(startIdx, frame);

    // Spectrum → log magnitude.
    const re = this.fft.re;
    const im = this.fft.im;
    let ss = 0;
    for (let i = 0; i < n; i++) {
      const v = frame[i];
      ss += v * v;
      re[i] = v * this.window[i];
    }
    im.fill(0);
    this.fft.transform(re, im);
    const rms = Math.sqrt(ss / n);
    const cur = this.curLog;
    const g = o.logGamma * this.norm;
    for (let k = 0; k <= n / 2; k++) cur[k] = Math.log1p(g * Math.hypot(re[k], im[k]));

    let flux = 0;
    if (this.hasPrev) {
      const prev = this.prevLog;
      for (let k = this.kLo; k <= this.kHi; k++) {
        const ref = Math.max(prev[k - 1], prev[k], k + 1 <= n / 2 ? prev[k + 1] : prev[k]);
        const d = cur[k] - ref;
        if (d > 0) flux += d;
      }
      flux /= this.kHi - this.kLo + 1;
    }
    // Swap buffers: this frame becomes the reference for the next one.
    this.curLog = this.prevLog;
    this.prevLog = cur;
    const firstFrame = !this.hasPrev;
    this.hasPrev = true;
    this.lastFlux = flux;
    this.lastRms = rms;

    // Threshold from the median of PAST flux values (the current one is not included).
    const med = this.median();
    const since = frameTime - this.lastOnset;
    const mask = since > 0 && Number.isFinite(since) ? o.maskGain * this.lastPeakFlux * Math.exp(-since / o.maskSeconds) : 0;
    const thr = o.thresholdMultiplier * med + this.delta + mask;
    if (!firstFrame) this.pushHistory(flux);

    // Evaluate the candidate (previous frame) now that we know the next flux.
    let result: Onset | null = null;
    if (this.hasCand && this.enabled) {
      const c = this.candFlux;
      const gate = Math.max(o.minGateRms, this.noiseRms * o.gateFactor);
      if (c > this.candThr && c >= this.prevFlux && c > flux && this.candRms > gate) {
        const t = this.refine(this.candStart);
        if (t - this.lastOnset >= o.refractoryMs / 1000) {
          this.lastOnset = t;
          this.lastPeakFlux = c;
          result = { time: t, strength: c / this.candThr };
        }
      }
    }
    if (this.hasCand) this.prevFlux = this.candFlux;
    this.candFlux = flux;
    this.candThr = thr;
    this.candRms = rms;
    this.candStart = startIdx;
    this.hasCand = !firstFrame;
    return result;
  }

  private pushHistory(v: number): void {
    this.hist[this.histPos] = v;
    this.histPos = (this.histPos + 1) % this.hist.length;
    if (this.histCount < this.hist.length) this.histCount++;
  }

  private median(): number {
    const c = this.histCount;
    if (c === 0) return 0;
    const s = this.sortBuf.subarray(0, c);
    s.set(this.hist.subarray(0, c));
    s.sort();
    return c & 1 ? s[c >> 1] : 0.5 * (s[(c >> 1) - 1] + s[c >> 1]);
  }

  /** Attack time (seconds) near the candidate frame starting at absolute sample `frameStart`. */
  private refine(frameStart: number): number {
    const o = this.opts;
    const sr = o.sampleRate;
    const n = o.frameSize;
    const fallback = (frameStart + 0.6 * n) / sr;
    const B = Math.max(8, Math.round(sr * 0.0007));
    const pre = Math.max(4, Math.round((0.006 * sr) / B));
    const post = 3;
    const from = Math.max(this.samples.begin + 1, frameStart - Math.round(o.refineLookback * sr) - pre * B);
    const to = Math.min(this.samples.end, frameStart + n + o.hopSize);
    const nb = Math.floor((to - from) / B);
    if (nb < pre + post + 1) return fallback;
    const e = new Float64Array(nb);
    let maxE = 0;
    for (let b = 0; b < nb; b++) {
      let s = 0;
      const base = from + b * B;
      for (let i = 0; i < B; i++) {
        const d = this.samples.get(base + i) - this.samples.get(base + i - 1);
        s += d * d;
      }
      e[b] = s;
      if (s > maxE) maxE = s;
    }
    if (maxE <= 0) return fallback;
    // Tiny absolute floor so digital silence before the attack does not give infinite ratios on dither.
    const eps = maxE * 1e-6 + 1e-12;
    let bestB = -1;
    let bestRatio = 0;
    for (let b = pre; b + post <= nb; b++) {
      let before = 0;
      for (let j = b - pre; j < b; j++) before += e[j];
      before /= pre;
      let after = 0;
      for (let j = b; j < b + post; j++) after += e[j];
      after /= post;
      if (after < 0.1 * maxE) continue;
      const ratio = after / (before + eps);
      if (ratio >= o.refineRatio) {
        // First qualifying block; but if the next blocks give a much sharper jump (the attack is
        // straddling this block) keep scanning while the ratio keeps growing.
        if (bestB < 0 || ratio > bestRatio) {
          bestB = b;
          bestRatio = ratio;
        } else break;
      } else if (bestB >= 0) break;
    }
    if (bestB < 0) return fallback;
    // Soft attacks (thumb, brush) ramp up over several ms: walk back to where the rise starts,
    // i.e. while the preceding block is still clearly above the local background level.
    const bgFrom = Math.max(0, bestB - 16);
    const bg: number[] = [];
    for (let j = bgFrom; j < bestB; j++) bg.push(e[j]);
    bg.sort((x, y) => x - y);
    const base = bg.length ? bg[Math.floor(bg.length * 0.2)] : 0;
    const maxBack = Math.round((0.012 * sr) / B);
    let b0 = bestB;
    while (b0 > bgFrom + 1 && bestB - b0 < maxBack && e[b0 - 1] > 2 * base + eps && e[b0 - 1] < e[b0] * 1.05) b0--;
    if (b0 < bestB) return (from + b0 * B) / sr;
    // Sharp attack inside the block: if the block's own energy is small relative to the next,
    // the attack is near its end.
    const eb = e[bestB];
    const en = bestB + 1 < nb ? e[bestB + 1] : eb;
    const posInBlock = en > 0 ? Math.max(0, Math.min(1, 1 - eb / en)) : 0;
    return (from + bestB * B + posInBlock * B * 0.5) / sr;
  }
}
