/** Message shapes between the mic AudioWorklet, the analysis Worker and the main thread. */
import type { MicAnalyzerOptions, StrumFeatures } from './analyzer';

/** Worklet → analyser (Worker or main thread): one mono block. */
export interface MicBlockMessage {
  samples: Float32Array;
  /** AudioContext frame index of samples[0]. */
  frame: number;
}

/** Main → Worker. */
export type MainToWorkerMessage =
  | { type: 'init'; sampleRate: number; port: MessagePort; options?: Omit<MicAnalyzerOptions, 'sampleRate'> }
  | { type: 'relearn' }
  | { type: 'stop' };

/** Worker → main. */
export type WorkerToMainMessage =
  | { type: 'onset'; time: number; strength: number }
  | { type: 'features'; features: StrumFeatures }
  | { type: 'level'; rms: number; noiseFloor: number; learning: boolean }
  | { type: 'error'; message: string };
