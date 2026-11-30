/** Pure pieces of the add-a-song pipeline (kept import-light for tests). */
import type { ReanalysisOutcome } from '../storage/reanalysis';
import type { AnalysisProgress } from '../types';

export type JobStage = 'hash' | 'decode' | AnalysisProgress['stage'] | 'save';

export interface JobProgress {
  stage: JobStage;
  /** 0..1 overall. */
  progress: number;
  /** The file is already stored but was analysed by an older chord engine: this run upgrades it. */
  upgrade?: boolean;
}

export interface JobResult {
  songId: string;
  reused: boolean;
  /** An already-stored song was re-analysed by the new chord engine (edits kept). */
  upgraded?: ReanalysisOutcome;
  /** Something the player should be told (e.g. storage full). */
  notice?: string;
}

export const QUOTA_NOTICE = "Saved chart only — storage full; you'll need to re-pick the file to play.";

export const UPGRADE_FAILED_NOTICE = "This song is already in your library. The new chord engine couldn't re-analyse it, so your old chords are kept.";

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

