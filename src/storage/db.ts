/**
 * IndexedDB persistence (via `idb`). Songs are kept on this device for good:
 * the full SongRecord — original audio Blob, chart, title, art — is stored so
 * the app can replay without re-upload or re-analysis.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { DEFAULT_SETTINGS, DIFFICULTIES, type BestScore, type Difficulty, type Settings, type SongRecord } from '../types';
import { migrateSettingsDifficulty, migrateSong } from './migrate';
import { requestPersistence } from './persist';

const DB_NAME = 'guitar-zero';
/** v2: charts carry per-level data (`chart.levels`); old records are upgraded lazily on read. */
const DB_VERSION = 2;
const SETTINGS_KEY = 'settings';
/** Player progress lives next to the settings (same store, own key): no schema bump needed. */
const PROGRESS_KEY = 'progress';

/** Player progress (stage 3: tutorial; stage 5 grows achievements/unlocks). */
export interface Progress {
  tutorialComplete: boolean;
  /** Achievement ids, in the order earned. Stage 3 placeholder: 'tutorial-complete'. */
  achievements: string[];
}

export const DEFAULT_PROGRESS: Progress = { tutorialComplete: false, achievements: [] };

export const ACHIEVEMENT_LABELS: Record<string, string> = { 'tutorial-complete': 'Tutorial complete' };

interface GZSchema extends DBSchema {
  songs: { key: string; value: SongRecord; indexes: { createdAt: number } };
  settings: { key: string; value: Settings | Progress };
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

/** Upgrade an old record in memory and write it back (best effort). */
async function current(rec: SongRecord): Promise<SongRecord> {
  let up: SongRecord | null = null;
  try {
    up = migrateSong(rec);
  } catch (err) {
    console.warn('Could not migrate song', rec.id, err);
  }
  if (!up) return rec;
  try {
    await (await db()).put('songs', up);
  } catch {
    /* keep the in-memory upgrade even if the write fails */
  }
  return up;
}

/** Newest first. */
export async function listSongs(): Promise<SongRecord[]> {
  const all = await (await db()).getAll('songs');
  const up = await Promise.all(all.map(current));
  return up.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getSong(id: string): Promise<SongRecord | undefined> {
  const rec = await (await db()).get('songs', id);
  return rec ? current(rec) : undefined;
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

function clamp(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

/** Merge whatever is stored over defaults, dropping invalid values. */
export function sanitizeSettings(raw: Partial<Settings> | undefined | null): Settings {
  const r = migrateSettingsDifficulty(raw) ?? {};
  const d = DEFAULT_SETTINGS;
  return {
    reducedMotion: typeof r.reducedMotion === 'boolean' ? r.reducedMotion : d.reducedMotion,
    colorBlind: typeof r.colorBlind === 'boolean' ? r.colorBlind : d.colorBlind,
    effectsVolume: clamp(r.effectsVolume, 0, 1, d.effectsVolume),
    musicVolume: clamp(r.musicVolume, 0, 1, d.musicVolume),
    latencyOffsetMs: Math.round(clamp(r.latencyOffsetMs, -200, 200, d.latencyOffsetMs)),
    difficulty: DIFFICULTIES.includes(r.difficulty as Difficulty) ? (r.difficulty as Difficulty) : d.difficulty,
    highwayTheme: typeof r.highwayTheme === 'string' ? r.highwayTheme : d.highwayTheme,
    // Stage 3 fields: settings saved by stages 1–2 simply don't have them (defaults apply).
    inputMode: r.inputMode === 'mic' || r.inputMode === 'tap' ? r.inputMode : d.inputMode,
    ...(typeof r.micDeviceId === 'string' && r.micDeviceId ? { micDeviceId: r.micDeviceId } : {}),
    micSensitivity: clamp(r.micSensitivity, 0, 1, d.micSensitivity),
    // Session-only: the headphones question is asked again after every reload.
    headphonesConfirmed: false,
    calibrated: typeof r.calibrated === 'boolean' ? r.calibrated : d.calibrated,
  };
}

/** Settings as they come back from storage (old shapes upgraded, bad values dropped). */
export function migrateStoredSettings(raw: unknown): Settings {
  return sanitizeSettings(raw && typeof raw === 'object' ? (raw as Partial<Settings>) : undefined);
}

export function sanitizeProgress(raw: unknown): Progress {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Progress>;
  const achievements = Array.isArray(r.achievements) ? [...new Set(r.achievements.filter((a): a is string => typeof a === 'string'))] : [];
  return { tutorialComplete: r.tutorialComplete === true, achievements };
}

export async function loadProgress(): Promise<Progress> {
  try {
    return sanitizeProgress(await (await db()).get('settings', PROGRESS_KEY));
  } catch {
    return { ...DEFAULT_PROGRESS, achievements: [] };
  }
}

/** Mark the tutorial done and award its achievement. Resolves with the new progress (and whether the achievement is new). */
export async function completeTutorial(): Promise<{ progress: Progress; newAchievement: boolean }> {
  const prev = await loadProgress();
  const newAchievement = !prev.achievements.includes('tutorial-complete');
  const progress: Progress = { tutorialComplete: true, achievements: newAchievement ? [...prev.achievements, 'tutorial-complete'] : prev.achievements };
  await (await db()).put('settings', progress, PROGRESS_KEY);
  return { progress, newAchievement };
}

export async function loadSettings(): Promise<Settings> {
  try {
    return migrateStoredSettings(await (await db()).get('settings', SETTINGS_KEY));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(s: Settings): Promise<void> {
  await (await db()).put('settings', sanitizeSettings(s), SETTINGS_KEY);
}
