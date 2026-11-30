/**
 * IndexedDB persistence (via `idb`). Songs are kept on this device for good:
 * the full SongRecord — original audio Blob, chart, title, art — is stored so
 * the app can replay without re-upload or re-analysis.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { DEFAULT_SETTINGS, type BestScore, type Difficulty, type Settings, type SongRecord } from '../types';
import { requestPersistence } from './persist';

const DB_NAME = 'guitar-zero';
const DB_VERSION = 1;
const SETTINGS_KEY = 'settings';

interface GZSchema extends DBSchema {
  songs: { key: string; value: SongRecord; indexes: { createdAt: number } };
  settings: { key: string; value: Settings };
}

let dbPromise: Promise<IDBPDatabase<GZSchema>> | null = null;
let persistenceRequested = false;

function db(): Promise<IDBPDatabase<GZSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<GZSchema>(DB_NAME, DB_VERSION, {
      upgrade(d) {
        if (!d.objectStoreNames.contains('songs')) {
          const songs = d.createObjectStore('songs', { keyPath: 'id' });
          songs.createIndex('createdAt', 'createdAt');
        }
        if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings');
      },
      blocking() {
        // Another tab wants to upgrade: let it.
        void closeDB();
      },
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

/** Close the connection (tests use this to simulate an app restart). */
export async function closeDB(): Promise<void> {
  const p = dbPromise;
  dbPromise = null;
  if (p) {
    try {
      (await p).close();
    } catch {
      /* already gone */
    }
  }
}

/** Newest first. */
export async function listSongs(): Promise<SongRecord[]> {
  const all = await (await db()).getAll('songs');
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getSong(id: string): Promise<SongRecord | undefined> {
  return (await db()).get('songs', id);
}

export async function countSongs(): Promise<number> {
  return (await db()).count('songs');
}

export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number; inner?: unknown };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014 ||
    (e.inner !== undefined && isQuotaError(e.inner))
  );
}

export interface PutSongResult {
  /** False when storage was full and only the chart could be kept. */
  audioStored: boolean;
}

async function writeSong(rec: SongRecord): Promise<void> {
  const tx = (await db()).transaction('songs', 'readwrite');
  // Await both: a quota failure can surface on put() or on commit.
  await Promise.all([tx.store.put(rec), tx.done]);
}

/**
 * Store a song. If the browser is out of space we retry without the audio
 * Blob so at least the (small) chart survives; the caller should tell the
 * player they'll need to re-pick the file to play.
 */
export async function putSong(rec: SongRecord): Promise<PutSongResult> {
  let audioStored = rec.audio !== undefined;
  try {
    await writeSong(rec);
  } catch (err) {
    if (!isQuotaError(err) || rec.audio === undefined) throw err;
    const chartOnly: SongRecord = { ...rec };
    delete chartOnly.audio;
    await writeSong(chartOnly);
    audioStored = false;
  }
  if (!persistenceRequested) {
    persistenceRequested = true;
    void requestPersistence();
  }
  return { audioStored };
}

export async function deleteSong(id: string): Promise<void> {
  await (await db()).delete('songs', id);
}

export async function deleteAllSongs(): Promise<void> {
  await (await db()).clear('songs');
}

/** Record a score; resolves true if it beat (or set) the stored best. */
export async function saveBest(id: string, d: Difficulty, score: BestScore): Promise<boolean> {
  const tx = (await db()).transaction('songs', 'readwrite');
  const rec = await tx.store.get(id);
  if (!rec) {
    await tx.done;
    return false;
  }
  const prev = rec.best?.[d];
  const isBest = !prev || score.score > prev.score;
  if (isBest) {
    rec.best = { ...rec.best, [d]: score };
    await tx.store.put(rec);
  }
  await tx.done;
  return isBest;
}

const DIFFS: Difficulty[] = ['easy', 'medium', 'hard'];

function clamp(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

/** Merge whatever is stored over defaults, dropping invalid values. */
export function sanitizeSettings(raw: Partial<Settings> | undefined | null): Settings {
  const r = raw ?? {};
  const d = DEFAULT_SETTINGS;
  return {
    reducedMotion: typeof r.reducedMotion === 'boolean' ? r.reducedMotion : d.reducedMotion,
    colorBlind: typeof r.colorBlind === 'boolean' ? r.colorBlind : d.colorBlind,
    effectsVolume: clamp(r.effectsVolume, 0, 1, d.effectsVolume),
    musicVolume: clamp(r.musicVolume, 0, 1, d.musicVolume),
    latencyOffsetMs: Math.round(clamp(r.latencyOffsetMs, -200, 200, d.latencyOffsetMs)),
    difficulty: DIFFS.includes(r.difficulty as Difficulty) ? (r.difficulty as Difficulty) : d.difficulty,
    highwayTheme: typeof r.highwayTheme === 'string' ? r.highwayTheme : d.highwayTheme,
  };
}

export async function loadSettings(): Promise<Settings> {
  try {
    return sanitizeSettings(await (await db()).get('settings', SETTINGS_KEY));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(s: Settings): Promise<void> {
  await (await db()).put('settings', sanitizeSettings(s), SETTINGS_KEY);
}
