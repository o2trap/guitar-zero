/**
 * Sample-rate conversion for mono Float32 signals.
 *
 * `resample` is a band-limited windowed-sinc interpolator (Blackman window, table lookup),
 * good enough for analysis input (we only need clean content below ~5 kHz). `resampleLinear`
 * is a cheap fallback.
 */

/** Taps on each side of the kernel (in output-band units). 16 gives > 60 dB stop-band. */
const DEFAULT_HALF_WIDTH = 16;
/** Kernel table resolution (entries per input sample). */
const TABLE_RES = 512;

/** Linear interpolation resampler. Returns the input unchanged when the rates match. */
export function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  checkRates(fromRate, toRate);
  if (fromRate === toRate) return input;
  const outLen = Math.max(0, Math.round((input.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const step = fromRate / toRate;
  const last = input.length - 1;
  for (let n = 0; n < outLen; n++) {
    const t = n * step;
    const i = Math.floor(t);
    if (i >= last) {
      out[n] = last >= 0 ? input[last] : 0;
    } else {
      const f = t - i;
      out[n] = input[i] * (1 - f) + input[i + 1] * f;
    }
  }
  return out;
}

/**
 * Windowed-sinc resampler. When downsampling, the low-pass cutoff follows the output Nyquist
 * (with a small guard band) so content above it is removed rather than aliased.
 * Returns the input unchanged when the rates match.
 */
export function resample(
  input: Float32Array,
  fromRate: number,
  toRate: number,
  halfWidth: number = DEFAULT_HALF_WIDTH,
): Float32Array {
  checkRates(fromRate, toRate);
  if (fromRate === toRate) return input;
  const ratio = toRate / fromRate;
  const outLen = Math.max(0, Math.round(input.length * ratio));
  const out = new Float32Array(outLen);
  if (input.length === 0) return out;

  // Cutoff relative to the input Nyquist (1 = input Nyquist).
  const cutoff = Math.min(1, ratio) * 0.95;
  // Kernel half-width measured in input samples.
  const W = Math.ceil(halfWidth / cutoff);
  const table = buildKernelTable(W, cutoff);
  const step = 1 / ratio;
  const len = input.length;

  for (let n = 0; n < outLen; n++) {
    const t = n * step;
    const center = Math.floor(t);
    const kStart = Math.max(0, center - W + 1);
    const kEnd = Math.min(len - 1, center + W);
    let acc = 0;
    for (let k = kStart; k <= kEnd; k++) {
      const d = Math.abs(t - k) * TABLE_RES;
      const di = d | 0;
      if (di >= table.length - 1) continue;
      const f = d - di;
      acc += input[k] * (table[di] + (table[di + 1] - table[di]) * f);
    }
    out[n] = acc;
  }
  return out;
}

/** Kernel h(x) = cutoff * sinc(cutoff * x) * blackman(x / W), sampled at x = i / TABLE_RES. */
function buildKernelTable(W: number, cutoff: number): Float32Array {
  const size = W * TABLE_RES + 2;
  const table = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = i / TABLE_RES;
    if (x >= W) {
      table[i] = 0;
      continue;
    }
    const a = Math.PI * cutoff * x;
    const sinc = x === 0 ? 1 : Math.sin(a) / a;
    // Symmetric Blackman window over [-W, W], evaluated at |x|.
    const u = (x / W + 1) / 2; // 0.5 at centre, 1 at edge
    const win = 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);
    table[i] = cutoff * sinc * win;
  }
  return table;
}

function checkRates(fromRate: number, toRate: number): void {
  if (!(fromRate > 0) || !(toRate > 0) || !Number.isFinite(fromRate) || !Number.isFinite(toRate)) {
    throw new RangeError(`Invalid sample rates: ${fromRate} -> ${toRate}`);
  }
}
