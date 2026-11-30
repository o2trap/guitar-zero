/** The add-a-song pipeline: hash → reuse or decode → analyse → save. */
import { analyzeAudio } from '../analysis/client';
import { decodeFile, hashFile } from '../audio/decode';
import { getSong, putSong } from '../storage/db';
import type { SongRecord } from '../types';
import { QUOTA_NOTICE, overallProgress, type JobProgress, type JobResult } from './analyzeProgress';
import { titleFromFileName } from '../ui/format';

export { QUOTA_NOTICE, STAGE_TEXT, overallProgress, type JobProgress, type JobResult, type JobStage } from './analyzeProgress';

export async function runAnalyzeJob(file: File, onProgress: (p: JobProgress) => void, signal?: AbortSignal): Promise<JobResult> {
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
  const chart = await analyzeAudio(buffer, (p) => onProgress({ stage: p.stage, progress: overallProgress(p) }), { signal });
  signal?.throwIfAborted();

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
