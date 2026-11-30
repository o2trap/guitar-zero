/** The add-a-song pipeline: hash → reuse or decode → analyse → save. */
import { analyzeAudio } from '../analysis/client';
import { decodeFile, hashFile } from '../audio/decode';
import { getSong, putSong } from '../storage/db';
import type { AnalysisProgress, SongRecord } from '../types';
import { titleFromFileName } from '../ui/format';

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

export async function runAnalyzeJob(file: File, onProgress: (p: JobProgress) => void): Promise<JobResult> {
  onProgress({ stage: 'hash', progress: 0.02 });
  const songId = await hashFile(file);
  const existing = await getSong(songId);
  if (existing) {
    // Same bytes analysed before: reuse. Re-attach audio if only the chart was kept.
    if (existing.source === 'file' && !existing.audio) {
      onProgress({ stage: 'save', progress: 0.9 });
      const res = await putSong({ ...existing, audio: file });
      return { songId, reused: true, notice: res.audioStored ? undefined : QUOTA_NOTICE };
    }
    return { songId, reused: true };
  }

  onProgress({ stage: 'decode', progress: 0.05 });
  const buffer = await decodeFile(file);
  onProgress({ stage: 'beats', progress: 0.15 });
  const chart = await analyzeAudio(buffer, (p) => onProgress({ stage: p.stage, progress: overallProgress(p) }));

  onProgress({ stage: 'save', progress: 0.96 });
  const rec: SongRecord = {
    id: songId,
    source: 'file',
    title: titleFromFileName(file.name),
    chart,
    audio: file,
    createdAt: Date.now(),
    best: {},
  };
  const res = await putSong(rec);
  onProgress({ stage: 'done', progress: 1 });
  return { songId, reused: false, notice: res.audioStored ? undefined : QUOTA_NOTICE };
}
