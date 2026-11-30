/**
 * The app's one re-analysis queue, wired to IndexedDB, the audio decoder and the analysis worker.
 * Created lazily (nothing runs until something asks for it).
 */
import { analyzeAudio } from '../analysis/client';
import { ANALYSIS_VERSION } from '../analysis/essentiaAnalyzer';
import { decodeFile } from '../audio/decode';
import { commitReanalysis, getSong, listSongs, loadReanalysisMeta, mapReanalysisMeta, updateReanalysisEntry } from './db';
import { ReanalysisQueue, type QueueDeps } from './reanalysisQueue';

export { ANALYSIS_VERSION };

/** Decode (main thread, async) then analyse in the worker. Progress: decode 0–10 %, analysis 10–100 %. */
export async function analyzeStoredAudio(audio: Blob, onProgress: (p: number) => void, signal: AbortSignal) {
  onProgress(0.01);
  const buffer = await decodeFile(audio);
  signal.throwIfAborted();
  onProgress(0.1);
  return analyzeAudio(buffer, (p) => onProgress(0.1 + 0.9 * Math.min(1, Math.max(0, p.progress))), { signal });
}

export const realQueueDeps: QueueDeps = {
  version: ANALYSIS_VERSION,
  listSongs,
  getSong,
  loadMeta: loadReanalysisMeta,
  updateEntry: updateReanalysisEntry,
  mapMeta: mapReanalysisMeta,
  commit: (id, chart, now) => commitReanalysis(id, chart, { now }),
  analyze: analyzeStoredAudio,
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

let queue: ReanalysisQueue | null = null;

export function reanalysisQueue(): ReanalysisQueue {
  if (!queue) queue = new ReanalysisQueue(realQueueDeps);
  return queue;
}
