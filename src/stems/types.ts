/**
 * Shared constants and types for in-browser stem separation (Demucs htdemucs_6s, ONNX).
 *
 * The ONNX export (demucs-onnx, see docs/STEMS.md) bakes the whole hybrid model into one graph:
 * input `mix` float32 [1, 2, 343980] (7.8 s of 44.1 kHz stereo, raw samples), output `stems`
 * float32 [1, 6, 2, 343980]. STFT / iSTFT (n_fft 4096, hop 1024, as conv1d) and the per-segment
 * normalisation are INSIDE the graph, so the host only chunks, overlap-adds and sums.
 */

/** Sample rate the model was trained on (input and output). */
export const MODEL_SAMPLE_RATE = 44100;
/** Samples per channel in one model segment (fixed in the graph). */
export const SEGMENT_SAMPLES = 343980;
/** Fraction of a segment shared by consecutive chunks (demucs default 0.25). */
export const OVERLAP_FRACTION = 0.25;

/** Output order of the htdemucs_6s `stems` tensor. */
export const STEM_NAMES = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;
export type StemName = (typeof STEM_NAMES)[number];

export interface StereoBuffer {
  left: Float32Array;
  right: Float32Array;
}

export type Stems = Record<StemName, StereoBuffer>;

export interface SeparationInput {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

export interface SeparationProgress {
  /** Segments finished. */
  done: number;
  /** Segments in total. */
  total: number;
  /** Estimated seconds left (0 until the first segment has finished). */
  etaSec: number;
}

/** Inference backend. WASM is always single-threaded (no COOP/COEP → no SharedArrayBuffer). */
export type StemBackend = 'webgpu' | 'wasm';
