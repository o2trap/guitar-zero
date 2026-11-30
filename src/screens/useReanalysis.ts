import { useSyncExternalStore } from 'react';
import type { QueueSnapshot } from '../storage/reanalysisQueue';
import { reanalysisQueue } from '../storage/reanalysisService';

/** Live view of the background re-analysis queue (jobs, progress, bookkeeping). */
export function useReanalysis(): QueueSnapshot {
  const q = reanalysisQueue();
  return useSyncExternalStore(q.subscribe, q.getSnapshot);
}
