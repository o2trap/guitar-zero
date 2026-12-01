/**
 * IndexedDB persistence (via `idb`). Songs are kept on this device for good:
 * the full SongRecord — original audio Blob, chart, title, art — is stored so
 * the app can replay without re-upload or re-analysis.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { DEFAULT_SETTINGS, DIFFICULTIES, type BackingMeta, type BestScore, type Chart, type Difficulty, type Settings, type SongRecord } from '../types';
import { applyReanalysis, migrateSettingsDifficulty, migrateSong } from './migrate';
import { requestPersistence } from './persist';
import { classifyOutcome, entryAfterSuccess, sanitizeMeta, type ReanalysisEntry, type ReanalysisMeta, type ReanalysisOutcome } from './reanalysis';

const DB_NAME = 'guitar-zero';
/**
 * v2: charts carry per-level data (`chart.levels`); old records are upgraded lazily on read.
 * v3 (stage 4): `stems` store for separated backing tracks (see stems.ts). Songs are untouched.
 */
const DB_VERSION = 3;
const SETTINGS_KEY = 'settings';
/** Player progress lives next to the settings (same store, own key): no schema bump needed. */
const PROGRESS_KEY = 'progress';
/** Untouched copy of a stage-3 progress record, written once before it is first upgraded (never lose data). */
const PROGRESS_BACKUP_KEY = 'progress-v1-backup';
/** Re-analysis bookkeeping (failures / back-off, "(old chart)" marks, pending reviews), keyed by song id. */
const REANALYSIS_KEY = 'reanalysis';

/**
 * Player progress, stage-3 view. Stage 5 stores a superset under the same key (XP, stats,
 * dated achievements… see src/progression/types.ts); these two fields keep their meaning.
 */
export interface Progress {
  tutorialComplete: boolean;
  /** Achievement ids, in the order earned. Stage 3 placeholder: 'tutorial-complete'. */
  achievements: string[];
}

export const DEFAULT_PROGRESS: Progress = { tutorialComplete: false, achievements: [] };

export const ACHIEVEMENT_LABELS: Record<string, string> = { 'tutorial-complete': 'Tutorial complete' };

/** A backing track as stored in the `stems` store (stage 4). Keyed by `songId`. */
export interface StoredBacking {
  songId: string;
  blob: Blob;
  meta: BackingMeta;
}

export interface GZSchema extends DBSchema {
  songs: { key: string; value: SongRecord; indexes: { createdAt: number } };
  settings: { key: string; value: Settings | Progress | ReanalysisMeta | Record<string, unknown> };
  stems: { key: string; value: StoredBacking };
}

let dbPromise: Promise<IDBPDatabase<GZSchema>> | null = null;
let persistenceRequested = false;

/** The shared connection (stems.ts uses it for the `stems` store). */
export function openGZDB(): Promise<IDBPDatabase<GZSchema>> {
  return db();
}

function db(): Promise<IDBPDatabase<GZSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<GZSchema>(DB_NAME, DB_VERSION, {
      upgrade(d) {
        if (!d.objectStoreNames.contains('songs')) {
          const songs = d.createObjectStore('songs', { keyPath: 'id' });
          songs.createIndex('createdAt', 'createdAt');
        }
        if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings');
        // v3: backing tracks live apart from songs so listing songs never loads megabytes of audio.
        if (!d.objectStoreNames.contains('stems')) d.createObjectStore('stems', { keyPath: 'songId' });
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

/** Deletes the song, its re-analysis bookkeeping and its backing track (stage 4). */
export async function deleteSong(id: string): Promise<void> {
  const tx = (await db()).transaction(['songs', 'settings', 'stems'], 'readwrite');
  const settings = tx.objectStore('settings');
  const meta = sanitizeMeta(await settings.get(REANALYSIS_KEY));
  const ops: Promise<unknown>[] = [tx.objectStore('songs').delete(id), tx.objectStore('stems').delete(id)];
  if (meta[id]) {
    delete meta[id];
    ops.push(settings.put(meta, REANALYSIS_KEY));
  }
  await Promise.all([...ops, tx.done]);
}

export async function deleteAllSongs(): Promise<void> {
  const tx = (await db()).transaction(['songs', 'settings', 'stems'], 'readwrite');
  await Promise.all([tx.objectStore('songs').clear(), tx.objectStore('settings').delete(REANALYSIS_KEY), tx.objectStore('stems').clear(), tx.done]);
}

// ---- re-analysis (chord engine upgrades) ----

export async function loadReanalysisMeta(): Promise<ReanalysisMeta> {
  try {
    return sanitizeMeta(await (await db()).get('settings', REANALYSIS_KEY));
  } catch {
    return {};
  }
}

/** Read-modify-write one song's entry (`fn` returning undefined removes it). Resolves with the whole new meta. */
export async function updateReanalysisEntry(id: string, fn: (prev: ReanalysisEntry | undefined) => ReanalysisEntry | undefined): Promise<ReanalysisMeta> {
  const tx = (await db()).transaction('settings', 'readwrite');
  const meta = sanitizeMeta(await tx.store.get(REANALYSIS_KEY));
  const next = fn(meta[id]);
  if (next) meta[id] = next;
  else delete meta[id];
  await Promise.all([tx.store.put(meta, REANALYSIS_KEY), tx.done]);
  return meta;
}

/** Rewrite every entry at once (e.g. "Re-analyse all songs" clears the failure counters). */
export async function mapReanalysisMeta(fn: (id: string, prev: ReanalysisEntry) => ReanalysisEntry | undefined): Promise<ReanalysisMeta> {
  const tx = (await db()).transaction('settings', 'readwrite');
  const meta = sanitizeMeta(await tx.store.get(REANALYSIS_KEY));
  const out: ReanalysisMeta = {};
  for (const [id, e] of Object.entries(meta)) {
    const n = fn(id, e);
    if (n) out[id] = n;
  }
  await Promise.all([tx.store.put(out, REANALYSIS_KEY), tx.done]);
  return out;
}

export interface CommitReanalysisResult {
  record: SongRecord;
  outcome: ReanalysisOutcome;
  meta: ReanalysisMeta;
}

/**
 * Store a fresh automatic analysis for a song, through `applyReanalysis` (a user-edited chart keeps
 * its chords, beat grid and levels; only `autoChords` + `version` change). The song is re-read
 * inside the transaction, so edits saved while the analysis ran are respected. Best scores are
 * kept; the bookkeeping notes when the playable chart was replaced ("(old chart)" in the UI) or
 * that an edited chart has new automatic chords to review. Resolves null if the song was deleted
 * meanwhile. Throws (leaving the stored song untouched) if the write fails.
 */
export async function commitReanalysis(id: string, fresh: Chart, opts: { now?: number } = {}): Promise<CommitReanalysisResult | null> {
  const now = opts.now ?? Date.now();
  const tx = (await db()).transaction(['songs', 'settings'], 'readwrite');
  const songs = tx.objectStore('songs');
  const settings = tx.objectStore('settings');
  const stored = await songs.get(id);
  if (!stored) {
    await tx.done;
    return null;
  }
  const rec = migrateSong(stored) ?? stored;
  const merged = applyReanalysis(rec, fresh);
  const outcome = classifyOutcome(rec.chart, merged.chart);
  const meta = sanitizeMeta(await settings.get(REANALYSIS_KEY));
  const entry = entryAfterSuccess(meta[id], rec.chart, merged.chart, outcome, now);
  if (entry) meta[id] = entry;
  else delete meta[id];
  await Promise.all([songs.put(merged), settings.put(meta, REANALYSIS_KEY), tx.done]);
  return { record: merged, outcome, meta };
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

/** The stored progress record as-is (stage 3 or stage 5 shape, or undefined). */
export async function loadProgressRaw(): Promise<unknown> {
  return (await db()).get('settings', PROGRESS_KEY);
}

/**
 * Read-modify-write the progress record in one transaction. `fn` gets the raw stored value
 * and returns the object to store. The first time a stage-3 record (no `version`) is
 * replaced, an untouched copy is kept under 'progress-v1-backup'.
 */
export async function updateProgressRaw<T extends object>(fn: (raw: unknown) => T): Promise<T> {
  const tx = (await db()).transaction('settings', 'readwrite');
  const raw: unknown = await tx.store.get(PROGRESS_KEY);
  const next = fn(raw);
  const ops: Promise<unknown>[] = [tx.store.put(next as Record<string, unknown>, PROGRESS_KEY)];
  if (raw && typeof raw === 'object' && !('version' in raw) && (await tx.store.count(PROGRESS_BACKUP_KEY)) === 0) {
    ops.push(tx.store.put(raw as Record<string, unknown>, PROGRESS_BACKUP_KEY));
  }
  await Promise.all([...ops, tx.done]);
  return next;
}

/** Mark the tutorial done and award its achievement. Resolves with the new progress (and whether the achievement is new). */
export async function completeTutorial(): Promise<{ progress: Progress; newAchievement: boolean }> {
  let newAchievement = false;
  let progress: Progress = DEFAULT_PROGRESS;
  await updateProgressRaw((raw) => {
    const prev = sanitizeProgress(raw);
    newAchievement = !prev.achievements.includes('tutorial-complete');
    progress = { tutorialComplete: true, achievements: newAchievement ? [...prev.achievements, 'tutorial-complete'] : prev.achievements };
    // Keep every other field (stage 5 XP, stats, dates…); stage 5 code dates the new achievement.
    const base = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const dates = base.unlockedAt && typeof base.unlockedAt === 'object' ? (base.unlockedAt as Record<string, unknown>) : undefined;
    return {
      ...base,
      ...progress,
      ...(dates && newAchievement ? { unlockedAt: { ...dates, 'tutorial-complete': Date.now() } } : {}),
    };
  });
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
