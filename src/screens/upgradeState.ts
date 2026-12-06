/** What a song card shows about chord-engine upgrades (pure; see storage/reanalysis.ts). */
import { isOldChartBest, retryState, upgradeKind } from '../storage/reanalysis';
import type { QueueSnapshot } from '../storage/reanalysisQueue';
import { DIFFICULTIES, type Difficulty, type SongRecord } from '../types';

export type CardUpgrade =
  /** Being re-analysed in the background (progress 0..1). */
  | { kind: 'running'; progress: number }
  /** Waiting its turn in the queue. */
  | { kind: 'queued' }
  /** Outdated, audio not stored: re-pick the file to upgrade. */
  | { kind: 'repick' }
  /** Outdated YouTube song: suggest a rescan. */
  | { kind: 'rescan' }
  /** Gave up after the maximum attempts for this engine version (old chords kept). */
  | { kind: 'failed'; error?: string }
  /** Edited chart: the new engine's automatic chords are ready to compare. */
  | { kind: 'review' }
  | null;

export function cardUpgrade(song: SongRecord, snap: Pick<QueueSnapshot, 'jobs' | 'meta' | 'version'>, opts: { rescanSupported: boolean; now?: number }): CardUpgrade {
  const job = snap.jobs[song.id];
  if (job?.state === 'running') return { kind: 'running', progress: job.progress };
  if (job?.state === 'queued') return { kind: 'queued' };
  const entry = snap.meta[song.id];
  const kind = upgradeKind(song, snap.version);
  if (kind === 'chart-only') return { kind: 'repick' };
  if (kind === 'youtube') return opts.rescanSupported ? { kind: 'rescan' } : null;
  if (kind === 'file' && retryState(entry, snap.version, opts.now ?? Date.now()).kind === 'exhausted') return { kind: 'failed', error: entry?.lastError };
  if (entry?.reviewPending && song.chart.edited) return { kind: 'review' };
  return null;
}

/** Levels whose best score was set before a re-analysis replaced the chart (shown as "(old chart)"). */
export function oldChartLevels(song: SongRecord, snap: Pick<QueueSnapshot, 'meta'>): Partial<Record<Difficulty, boolean>> {
  const entry = snap.meta[song.id];
  const out: Partial<Record<Difficulty, boolean>> = {};
  for (const d of DIFFICULTIES) if (isOldChartBest(song.best?.[d], entry)) out[d] = true;
  return out;
}
