/**
 * Stage 4: separated backing tracks ("guitar removed") in IndexedDB.
 *
 * They live in their own `stems` object store (DB v3, see db.ts), keyed by song id (file hash or
 * `yt:<videoId>`), so listing songs never pulls megabytes of audio. Writing or deleting a backing
 * also updates `SongRecord.stems` in the same transaction, so the song card and play mode never
 * see a "ready" song without its audio (or the other way round).
 *
 * Deleting a song deletes its backing (`deleteSong` in db.ts). For YouTube songs only the backing
 * (everything except the guitar) is stored, never the captured original audio.
 */
import type { BackingMeta, SongRecord, SongStems } from '../types';
import { isQuotaError, openGZDB, type StoredBacking } from './db';

export type { StoredBacking } from './db';

export interface BackingInfo {
  songId: string;
  meta: BackingMeta;
}

/** Thrown by `putBacking` when the song isn't in the library (deleted while separating). */
export class SongGoneError extends Error {
  constructor(songId: string) {
    super(`Song ${songId} is no longer in the library.`);
    this.name = 'SongGoneError';
  }
}

/** Settings-store key remembering that the player accepted the model notice. */
const NOTICE_KEY = 'stemsModelNotice';

function sanitizeMeta(raw: Partial<BackingMeta> | undefined, blob: Blob): BackingMeta {
  const r = raw ?? {};
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
  return {
    createdAt: num(r.createdAt, Date.now()),
    engine: typeof r.engine === 'string' && r.engine ? r.engine : 'unknown',
    sampleRate: num(r.sampleRate, 44100),
    duration: num(r.duration, 0),
    bytes: blob.size,
    mime: blob.type || (typeof r.mime === 'string' ? r.mime : '') || 'application/octet-stream',
  };
}

/**
 * Store `blob` as the backing of `songId` and mark the song `stems: ready` (one transaction).
 * Rejects with `SongGoneError` if the song was deleted meanwhile (nothing is written), and with
 * the browser's quota error if storage is full (the song stays as it was).
 */
export async function putBacking(songId: string, blob: Blob, meta: Partial<BackingMeta>): Promise<SongRecord> {
  const m = sanitizeMeta(meta, blob);
  const tx = (await openGZDB()).transaction(['songs', 'stems'], 'readwrite');
  const songs = tx.objectStore('songs');
  const rec = await songs.get(songId);
  if (!rec) {
    tx.abort();
    await tx.done.catch(() => undefined);
    throw new SongGoneError(songId);
  }
  const stems: SongStems = { status: 'ready', backingKey: songId, createdAt: m.createdAt, engine: m.engine };
  const next: SongRecord = { ...rec, stems };
  const row: StoredBacking = { songId, blob, meta: m };
  await Promise.all([tx.objectStore('stems').put(row), songs.put(next), tx.done]);
  return next;
}

export async function getBacking(songId: string): Promise<StoredBacking | undefined> {
  return (await openGZDB()).get('stems', songId);
}

/** Remove a song's backing; the song (if still there) goes back to `stems: none`. */
export async function deleteBacking(songId: string): Promise<void> {
  const tx = (await openGZDB()).transaction(['songs', 'stems'], 'readwrite');
  const songs = tx.objectStore('songs');
  const rec = await songs.get(songId);
  const ops: Promise<unknown>[] = [tx.objectStore('stems').delete(songId)];
  if (rec?.stems) ops.push(songs.put({ ...rec, stems: { status: 'none' } }));
  await Promise.all([...ops, tx.done]);
}

/** Every stored backing (metadata only; the Blobs aren't read into memory by callers). */
export async function listBackings(): Promise<BackingInfo[]> {
  const db = await openGZDB();
  const out: BackingInfo[] = [];
  let cursor = await db.transaction('stems').store.openCursor();
  while (cursor) {
    out.push({ songId: cursor.value.songId, meta: cursor.value.meta });
    cursor = await cursor.continue();
  }
  return out;
}

/** Total size of all backings (Settings → Storage). */
export async function backingUsage(): Promise<{ count: number; bytes: number }> {
  const list = await listBackings();
  return { count: list.length, bytes: list.reduce((n, b) => n + (b.meta.bytes || 0), 0) };
}

/** Delete every backing track; songs go back to `stems: none` (charts, audio and scores kept). */
export async function deleteAllBackings(): Promise<void> {
  const tx = (await openGZDB()).transaction(['songs', 'stems'], 'readwrite');
  const songs = tx.objectStore('songs');
  const ops: Promise<unknown>[] = [tx.objectStore('stems').clear()];
  let cursor = await songs.openCursor();
  while (cursor) {
    if (cursor.value.stems && cursor.value.stems.status !== 'none') ops.push(cursor.update({ ...cursor.value, stems: { status: 'none' } }));
    cursor = await cursor.continue();
  }
  await Promise.all([...ops, tx.done]);
}

/**
 * Record that a full scan failed for `songId` (only the `stems` field changes: chart, audio and
 * scores stay as they were). Never throws; a song that's gone is ignored. A song that already has
 * a ready backing keeps it.
 */
export async function markStemsFailed(songId: string, error: string): Promise<void> {
  try {
    const tx = (await openGZDB()).transaction('songs', 'readwrite');
    const rec = await tx.store.get(songId);
    if (rec && rec.stems?.status !== 'ready') await tx.store.put({ ...rec, stems: { status: 'failed', error: error.slice(0, 300) } });
    await tx.done;
  } catch {
    /* best effort */
  }
}

/** Has the player accepted the model-download notice (size, source, licence status)? */
export async function loadModelNoticeAccepted(): Promise<boolean> {
  try {
    const v = (await (await openGZDB()).get('settings', NOTICE_KEY)) as { accepted?: unknown } | undefined;
    return v?.accepted === true;
  } catch {
    return false;
  }
}

export async function saveModelNoticeAccepted(accepted: boolean): Promise<void> {
  try {
    await (await openGZDB()).put('settings', { accepted, at: Date.now() }, NOTICE_KEY);
  } catch {
    /* best effort: the notice just shows again next time */
  }
}

export { isQuotaError };
