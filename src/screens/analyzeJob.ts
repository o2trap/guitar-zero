/**
 * The add-a-song pipeline: hash → reuse or decode → analyse → save.
 * Picking a file that's already stored but was analysed by an older chord engine re-analyses it
 * (merged with `applyReanalysis`: the player's chord edits and best scores are kept).
 */
import { analyzeAudio } from '../analysis/client';
import { ANALYSIS_VERSION } from '../analysis/essentiaAnalyzer';
import { decodeFile, hashFile } from '../audio/decode';
import { commitReanalysis, getSong, putSong, updateReanalysisEntry } from '../storage/db';
import { needsReanalysis } from '../storage/migrate';
import { recordFailure } from '../storage/reanalysis';
import type { SongRecord } from '../types';
import { QUOTA_NOTICE, UPGRADE_FAILED_NOTICE, overallProgress, type JobProgress, type JobResult } from './analyzeProgress';
import { titleFromFileName } from '../ui/format';

export { QUOTA_NOTICE, UPGRADE_FAILED_NOTICE, STAGE_TEXT, overallProgress, type JobProgress, type JobResult, type JobStage } from './analyzeProgress';

export async function runAnalyzeJob(file: File, onProgress: (p: JobProgress) => void, signal?: AbortSignal): Promise<JobResult> {
  onProgress({ stage: 'hash', progress: 0.02 });
  const songId = await hashFile(file);
  const existing = await getSong(songId);
  if (existing) {
    // Same bytes analysed before: reuse. Re-attach audio if only the chart was kept.
    let notice: string | undefined;
    if (existing.source === 'file' && !existing.audio) {
      onProgress({ stage: 'save', progress: 0.9 });
      const res = await putSong({ ...existing, audio: file });
      notice = res.audioStored ? undefined : QUOTA_NOTICE;
    }
    if (existing.source !== 'file' || !needsReanalysis(existing.chart, ANALYSIS_VERSION)) return { songId, reused: true, notice };
    // Analysed by an older chord engine: upgrade it now. If that fails the old chart stays and
    // the song is still usable (the failure counts towards the background queue's back-off).
    try {
      onProgress({ stage: 'decode', progress: 0.05, upgrade: true });
      const buffer = await decodeFile(file);
      onProgress({ stage: 'beats', progress: 0.15, upgrade: true });
      const fresh = await analyzeAudio(buffer, (p) => onProgress({ stage: p.stage, progress: overallProgress(p), upgrade: true }), { signal });
      signal?.throwIfAborted();
      onProgress({ stage: 'save', progress: 0.96, upgrade: true });
      const merged = await commitReanalysis(songId, fresh);
      onProgress({ stage: 'done', progress: 1, upgrade: true });
      return { songId, reused: false, upgraded: merged?.outcome, notice };
    } catch (err) {
      if (signal?.aborted) throw err;
      const msg = err instanceof Error && err.message ? err.message : String(err);
      await updateReanalysisEntry(songId, (e) => recordFailure(e, ANALYSIS_VERSION, Date.now(), msg)).catch(() => undefined);
      return { songId, reused: true, notice: notice ?? UPGRADE_FAILED_NOTICE };
    }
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
