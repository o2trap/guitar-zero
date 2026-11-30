/** Message protocol between `client.ts` and `worker.ts`. */
import type { AnalysisProgress, Chart } from '../types';

/** Main thread -> worker. `samples` (mono) should be transferred. */
export interface AnalyzeRequest {
  type: 'analyze';
  samples: Float32Array;
  sampleRate: number;
}

/** Worker -> main thread. */
export type AnalysisResponse =
  | ({ type: 'progress' } & AnalysisProgress)
  | { type: 'result'; chart: Chart }
  | { type: 'error'; message: string };
