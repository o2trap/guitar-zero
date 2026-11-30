/**
 * Small radix-2 FFT (no dependencies) + Hann window helpers. Pure; safe in Workers/AudioWorklets.
 *
 * `FFT` precomputes twiddles and the bit-reversal permutation for one power-of-two size and
 * reuses its scratch buffers, so per-frame calls allocate nothing.
 */

const windowCache = new Map<number, Float32Array>();

/** Periodic Hann window of length n (cached; do not mutate the result). */
export function hann(n: number): Float32Array {
  let w = windowCache.get(n);
  if (!w) {
    w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    windowCache.set(n, w);
  }
  return w;
}

export function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

export class FFT {
  readonly size: number;
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  readonly re: Float64Array;
  readonly im: Float64Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size) || size < 2) throw new Error(`FFT size must be a power of two ≥ 2, got ${size}`);
    this.size = size;
    const bits = Math.log2(size);
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >>> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / size);
    }
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
  }

  /** In-place forward transform of (re, im) — both must have length `size`. */
  transform(re: Float64Array, im: Float64Array): void {
    const n = this.size;
    const rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >>> 1;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const wr = this.cos[t];
          const wi = this.sin[t];
          const a = start + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }

  /**
   * Magnitude spectrum (bins 0..size/2) of `input` multiplied by `window` (when given). Input
   * shorter than `size` is zero-padded; longer input is truncated. Writes into `out` (length
   * ≥ size/2 + 1) and returns it.
   */
  magnitude(input: ArrayLike<number>, window: Float32Array | null, out?: Float32Array): Float32Array {
    const n = this.size;
    const re = this.re;
    const im = this.im;
    const len = Math.min(n, input.length);
    if (window) for (let i = 0; i < len; i++) re[i] = input[i] * window[i];
    else for (let i = 0; i < len; i++) re[i] = input[i];
    re.fill(0, len);
    im.fill(0);
    this.transform(re, im);
    const bins = n / 2 + 1;
    const res = out ?? new Float32Array(bins);
    for (let k = 0; k < bins; k++) res[k] = Math.hypot(re[k], im[k]);
    return res;
  }
}

const fftCache = new Map<number, FFT>();

/** Shared FFT instance for a size (not re-entrant across await points, fine for sync DSP). */
export function getFFT(size: number): FFT {
  let f = fftCache.get(size);
  if (!f) {
    f = new FFT(size);
    fftCache.set(size, f);
  }
  return f;
}
