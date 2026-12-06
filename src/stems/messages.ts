/** Protocol between separate.ts (main thread) and stems-worker.ts. */
import type { StemBackend, StereoBuffer } from './types';

export type OutputMode = 'stems' | 'backing';

export interface SeparateRequest {
  type: 'separate';
  /** The ONNX model file (Blob: passed by reference, not copied). */
  model: Blob;
  /** Transferred. Any sample rate; the worker resamples to 44.1 kHz. */
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  backend: StemBackend;
  /** 'stems' = all six stems; 'backing' = backing (all but guitar) + guitar only (less memory). */
  outputs: OutputMode;
}

export type StemsResponse =
  | { type: 'status'; stage: 'loading-model' | 'separating'; backend: StemBackend; note?: string }
  | { type: 'progress'; done: number; total: number; etaSec: number }
  | { type: 'result'; outputs: Record<string, StereoBuffer>; backend: StemBackend; seconds: number }
  | { type: 'error'; message: string };
