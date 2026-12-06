/**
 * Host-side pre/post-processing for the htdemucs ONNX graph, shared by the browser Worker
 * (onnxruntime-web) and the CI smoke test (onnxruntime-node). Pure TypeScript, no DOM.
 *
 * - The song is cut into fixed 7.8 s segments that overlap by a quarter segment.
 * - Each segment is normalised by the whole track's standard deviation (as `demucs.separate`
 *   does; the graph also normalises per segment internally), run through the model, and scaled
 *   back.
 * - Consecutive segments are cross-faded with complementary linear ramps over the overlap, so the
 *   weights sum to exactly 1 everywhere: an identity model reconstructs the input bit-for-bit
 *   (up to float rounding), with no fade at the very start or end of the song.
 * - Outputs are accumulated straight into the requested buffers (every stem, or e.g. just
 *   "backing" + "guitar"), so peak memory is input + outputs + one segment.
 */
import { resample } from '../analysis/resample';
import {
  MODEL_SAMPLE_RATE,
  OVERLAP_FRACTION,
  SEGMENT_SAMPLES,
  STEM_NAMES,
  type SeparationInput,
  type SeparationProgress,
  type StemName,
  type StereoBuffer,
} from './types';

export interface Chunk {
  /** First sample of the song covered by this chunk. */
  start: number;
  /** One past the last real (non-padding) sample. */
  end: number;
}

/** Overlap (samples) used for a segment length. */
export function overlapFor(segment: number): number {
  return Math.floor(segment * OVERLAP_FRACTION);
}

/**
 * Chunk layout for `total` samples: stride = segment - overlap; as few chunks as possible while
 * covering everything. Every chunk but the last is a full segment; the last one is padded with
 * zeros by the caller. Chunk i+1 overlaps chunk i by exactly `overlap` samples.
 */
export function planChunks(total: number, segment = SEGMENT_SAMPLES, overlap = overlapFor(segment)): Chunk[] {
  if (!(segment > 0) || overlap < 0 || overlap >= segment) throw new RangeError('invalid segment/overlap');
  if (total <= 0) return [];
  const stride = segment - overlap;
  const n = Math.max(1, Math.ceil((total - overlap) / stride));
  const chunks: Chunk[] = [];
  for (let i = 0; i < n; i++) {
    const start = i * stride;
    chunks.push({ start, end: Math.min(start + segment, total) });
  }
  return chunks;
}

/**
 * Cross-fade weights for chunk `index` of `count` (length = chunk.end - chunk.start). Ramps are
 * (k + 0.5) / overlap so a fade-in and the matching fade-out sum to exactly 1.
 */
export function chunkWeights(chunk: Chunk, index: number, count: number, segment = SEGMENT_SAMPLES, overlap = overlapFor(segment)): Float32Array {
  const len = chunk.end - chunk.start;
  const w = new Float32Array(len).fill(1);
  if (overlap === 0) return w;
  if (index > 0) for (let k = 0; k < Math.min(overlap, len); k++) w[k] = (k + 0.5) / overlap;
  if (index < count - 1) {
    const stride = segment - overlap;
    for (let j = 0; j < overlap && stride + j < len; j++) w[stride + j] *= 1 - (j + 0.5) / overlap;
  }
  return w;
}

/**
 * Runs one segment through the model. Input: planar stereo [L(segment) | R(segment)].
 * Output: [stems × 2 × segment] (the model's `stems` tensor without the batch axis). The runner
 * may reuse or keep its input only until its promise settles.
 */
export type SegmentRunner = (mix: Float32Array) => Promise<Float32Array>;

/** One output buffer = a weighted sum of stems (e.g. backing = everything but guitar). */
export interface OutputSpec {
  name: string;
  gains: Partial<Record<StemName, number>>;
}

/** Every stem on its own. */
export const ALL_STEMS_OUTPUTS: OutputSpec[] = STEM_NAMES.map((s) => ({ name: s, gains: { [s]: 1 } }));

/** "backing" (all stems except guitar) and "guitar". */
export const BACKING_OUTPUTS: OutputSpec[] = [
  { name: 'backing', gains: Object.fromEntries(STEM_NAMES.filter((s) => s !== 'guitar').map((s) => [s, 1])) },
  { name: 'guitar', gains: { guitar: 1 } },
];

export interface RunOptions {
  segment?: number;
  overlap?: number;
  /** Stems the model emits, in order. Default htdemucs_6s order. */
  stemNames?: readonly StemName[];
  onProgress?: (p: SeparationProgress) => void;
  signal?: AbortSignal;
  /** Clock in ms (tests). Default performance.now / Date.now. */
  now?: () => number;
}

export function abortError(message = 'Stem separation aborted'): Error {
  return typeof DOMException === 'function'
    ? new DOMException(message, 'AbortError')
    : Object.assign(new Error(message), { name: 'AbortError' });
}

/** Standard deviation of the mono downmix (1 for silence), as demucs.separate normalises. */
export function trackScale(left: Float32Array, right: Float32Array): number {
  const n = left.length;
  if (n === 0) return 1;
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const m = 0.5 * (left[i] + right[i]);
    sum += m;
    sumSq += m * m;
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  return std > 1e-4 ? std : 1;
}

/**
 * Chunked overlap-add separation of a 44.1 kHz stereo signal. Resolves with one StereoBuffer per
 * OutputSpec (same length as the input).
 */
export async function runSeparation(
  left: Float32Array,
  right: Float32Array,
  runner: SegmentRunner,
  outputs: readonly OutputSpec[],
  options: RunOptions = {},
): Promise<Record<string, StereoBuffer>> {
  if (left.length !== right.length) throw new RangeError('left and right must have the same length');
  const segment = options.segment ?? SEGMENT_SAMPLES;
  const overlap = options.overlap ?? overlapFor(segment);
  const stemNames = options.stemNames ?? STEM_NAMES;
  const now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const total = left.length;
  const chunks = planChunks(total, segment, overlap);
  const scale = trackScale(left, right);
  const inv = 1 / scale;

  const out: Record<string, StereoBuffer> = {};
  const gainRows = outputs.map((o) => {
    out[o.name] = { left: new Float32Array(total), right: new Float32Array(total) };
    return stemNames.map((s) => o.gains[s] ?? 0);
  });

  const mix = new Float32Array(2 * segment);
  const t0 = now();
  options.onProgress?.({ done: 0, total: chunks.length, etaSec: 0 });
  for (let i = 0; i < chunks.length; i++) {
    if (options.signal?.aborted) throw abortError();
    const { start, end } = chunks[i];
    const len = end - start;
    mix.fill(0);
    for (let k = 0; k < len; k++) {
      mix[k] = left[start + k] * inv;
      mix[segment + k] = right[start + k] * inv;
    }
    const y = await runner(mix);
    if (options.signal?.aborted) throw abortError();
    if (y.length !== stemNames.length * 2 * segment) {
      throw new Error(`model output has ${y.length} values, expected ${stemNames.length}x2x${segment}`);
    }
    const w = chunkWeights(chunks[i], i, chunks.length, segment, overlap);
    outputs.forEach((o, oi) => {
      const dst = out[o.name];
      const gains = gainRows[oi];
      for (let s = 0; s < gains.length; s++) {
        const g = gains[s] * scale;
        if (g === 0) continue;
        const offL = (2 * s) * segment;
        const offR = (2 * s + 1) * segment;
        for (let k = 0; k < len; k++) {
          dst.left[start + k] += y[offL + k] * w[k] * g;
          dst.right[start + k] += y[offR + k] * w[k] * g;
        }
      }
    });
    const done = i + 1;
    const elapsed = (now() - t0) / 1000;
    options.onProgress?.({ done, total: chunks.length, etaSec: (elapsed / done) * (chunks.length - done) });
  }
  return out;
}

/** Stereo at the model rate: mono is duplicated, other rates are resampled (windowed sinc). */
export function toModelInput(input: SeparationInput): { left: Float32Array; right: Float32Array } {
  if (input.left.length !== input.right.length) throw new RangeError('left and right must have the same length');
  if (input.sampleRate === MODEL_SAMPLE_RATE) return { left: input.left, right: input.right };
  const left = resample(input.left, input.sampleRate, MODEL_SAMPLE_RATE);
  const right = input.right === input.left ? left : resample(input.right, input.sampleRate, MODEL_SAMPLE_RATE);
  return { left, right };
}
