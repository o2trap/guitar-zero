/** Pure pieces of the add-a-song pipeline (kept import-light for tests). */
import type { AnalysisProgress } from '../types';

export type JobStage = 'hash' | 'decode' | AnalysisProgress['stage'] | 'save';

export interface JobProgress {
  stage: JobStage;
  /** 0..1 overall. */
  progress: number;
}

export interface JobResult {
  songId: string;
  reused: boolean;
  /** Something the player should be told (e.g. storage full). */
  notice?: string;
}

export const QUOTA_NOTICE = "Saved chart only — storage full; you'll need to re-pick the file to play.";

export const STAGE_TEXT: Record<JobStage, string> = {
  hash: 'Checking your library',
  decode: 'Decoding audio',
  beats: 'Finding the beat',
  chroma: 'Listening for harmony',
  chords: 'Naming the chords',
  done: 'Wrapping up',
  save: 'Saving to this device',
};

/** Map analysis progress into the overall bar (15%..95%). */
export function overallProgress(p: AnalysisProgress): number {
  return 0.15 + Math.min(1, Math.max(0, p.progress)) * 0.8;
}

