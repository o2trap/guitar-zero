/**
 * Store the result of a YouTube quick scan. A video that's already in the library (a rescan, e.g.
 * after a chord-engine upgrade) is merged through `commitReanalysis` → `applyReanalysis`: title,
 * art, best scores and the player's chord edits are kept; only the automatic analysis changes.
 */
import { commitReanalysis, putSong } from '../../storage/db';
import type { ReanalysisOutcome } from '../../storage/reanalysis';
import type { Chart, SongRecord } from '../../types';
import { splitVideoTitle, thumbnailUrl, youTubeSongId } from './ytMeta';

export interface SavedScan {
  songId: string;
  /** Set when an existing song was updated (rescan) rather than added. */
  outcome?: ReanalysisOutcome;
}

export async function saveYouTubeScan(videoId: string, chart: Chart, rawTitle: string, now = Date.now()): Promise<SavedScan> {
  const songId = youTubeSongId(videoId);
  const merged = await commitReanalysis(songId, chart, { now });
  if (merged) return { songId, outcome: merged.outcome };
  const meta = splitVideoTitle(rawTitle || 'YouTube video');
  const rec: SongRecord = {
    id: songId,
    source: 'youtube',
    title: meta.title,
    ...(meta.artist ? { artist: meta.artist } : {}),
    art: thumbnailUrl(videoId),
    chart,
    createdAt: now,
    best: {},
  };
  await putSong(rec);
  return { songId };
}
