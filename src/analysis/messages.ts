/** Message protocol between `client.ts` and `worker.ts`. */
import type { AnalysisProgress, Chart } from '../types';
import type { RawAnalysis } from './essentiaAnalyzer';

/** Main thread -> worker. `samples` (mono) should be transferred. */
export interface AnalyzeRequest {
  type: 'analyze';
  samples: Float32Array;
  sampleRate: number;
  /**
   * Optional. `raw: true` answers with `raw-result` (no levels). `timeScale`: song seconds per
   * audio second (2 = audio captured at 2x); see `AnalyzeOptions.timeScale`. `includeScores`
   * (raw only): add `RawAnalysis.scores` (per-frame chord log-likelihoods).
   */
  options?: { raw?: boolean; timeScale?: number; includeScores?: boolean };
}

/** Worker -> main thread. */
export type AnalysisResponse =
  | ({ type: 'progress' } & AnalysisProgress)
  | { type: 'result'; chart: Chart }
  | { type: 'raw-result'; result: RawAnalysis }
  | { type: 'error'; message: string };
