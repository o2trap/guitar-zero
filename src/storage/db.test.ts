// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Difficulty, type LevelChart, type SongRecord } from '../types';

const level = (difficulty: Difficulty): LevelChart => ({
  difficulty,
  chords: [{ time: 1, duration: 2, chord: 'C' }],
  strums: [{ time: 1, chord: 'C', isChange: true }],
});

// Keep storage tests independent of the analysis implementation.
vi.mock('../analysis/difficulty', () => ({
  buildAllLevels: vi.fn(() => ({ beginner: level('beginner'), advanced: level('advanced'), pro: level('pro') })),
}));
import {
  ACHIEVEMENT_LABELS,
  closeDB,
  completeTutorial,
  countSongs,
  deleteAllSongs,
  deleteSong,
  getSong,
  isQuotaError,
  listSongs,
  loadProgress,
  loadSettings,
  migrateStoredSettings,
  putSong,
  sanitizeProgress,
  sanitizeSettings,
  saveBest,
  saveSettings,
} from './db';

function song(id: string, createdAt = 1, withAudio = true): SongRecord {
  return {
    id,
    source: 'file',
    title: `Song ${id}`,
    chart: {
      chords: [{ time: 1, duration: 2, chord: 'C' }],
      beat: { bpm: 120, beats: [0, 0.5, 1], confidence: 0.9 },
      duration: 3,
      levels: { beginner: level('beginner'), advanced: level('advanced'), pro: level('pro') },
      version: 1,
    },
    audio: withAudio ? new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' }) : undefined,
    createdAt,
    best: {},
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await deleteAllSongs();
  await closeDB();
});

describe('songs store', () => {
  it('puts, lists newest first, gets and deletes', async () => {
    await putSong(song('a', 1));
    await putSong(song('b', 2));
    expect((await listSongs()).map((s) => s.id)).toEqual(['b', 'a']);
    expect((await getSong('a'))?.title).toBe('Song a');
    await deleteSong('a');
    expect(await getSong('a')).toBeUndefined();
    expect(await countSongs()).toBe(1);
  });

  it('keeps the full record incl. audio across a fresh connection', async () => {
    const res = await putSong(song('keep'));
    expect(res.audioStored).toBe(true);
    await closeDB(); // simulate the app being closed and reopened
    const back = await getSong('keep');
    expect(back?.chart.chords[0].chord).toBe('C');
    expect(back?.audio).toBeInstanceOf(Blob);
    expect(back?.audio?.size).toBe(4);
    expect(back?.audio?.type).toBe('audio/wav');
  });

  it('stores chart only when the audio blob hits the quota', async () => {
    const realPut = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (value && typeof value === 'object' && (value as SongRecord).audio) {
        throw new DOMException('full', 'QuotaExceededError');
      }
      return realPut.call(this, value, key);
    });
    const res = await putSong(song('big'));
    expect(res.audioStored).toBe(false);
    const back = await getSong('big');
    expect(back?.chart.duration).toBe(3);
    expect(back?.audio).toBeUndefined();
  });

  it('rethrows non-quota errors', async () => {
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('nope', 'DataError');
    });
    await expect(putSong(song('x'))).rejects.toThrow();
  });

  it('saveBest only keeps improvements', async () => {
    await putSong(song('s'));
    const best = { score: 1000, accuracy: 0.9, grade: 'A' as const, stars: 4, maxCombo: 10, at: 1 };
    expect(await saveBest('s', 'beginner', best)).toBe(true);
    expect(await saveBest('s', 'beginner', { ...best, score: 500 })).toBe(false);
    expect(await saveBest('s', 'beginner', { ...best, score: 1500 })).toBe(true);
    expect(await saveBest('missing', 'beginner', best)).toBe(false);
    const rec = await getSong('s');
    expect(rec?.best.beginner?.score).toBe(1500);
    expect(rec?.best.pro).toBeUndefined();
  });

  it('rebuilds levels and renames best scores for songs saved by an older version', async () => {
    const old = song('old') as unknown as { chart: Record<string, unknown>; best: Record<string, unknown> };
    delete old.chart.levels;
    old.best = { easy: { score: 10, accuracy: 0.5, grade: 'C', stars: 2, maxCombo: 3, at: 1 } };
    await putSong(old as unknown as SongRecord);
    await closeDB();
    const back = await getSong('old');
    expect(back?.chart.levels.pro.strums).toHaveLength(1);
    expect(back?.best.beginner?.score).toBe(10);
    expect((back?.best as Record<string, unknown>).easy).toBeUndefined();
    // Written back, so the next read is already current.
    expect((await listSongs())[0].chart.levels.beginner.difficulty).toBe('beginner');
  });
});

describe('settings', () => {
  it('returns defaults when empty, persists changes', async () => {
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
    await saveSettings({ ...DEFAULT_SETTINGS, latencyOffsetMs: 40, difficulty: 'pro' });
    await closeDB();
    const s = await loadSettings();
    expect(s.latencyOffsetMs).toBe(40);
    expect(s.difficulty).toBe('pro');
  });

  it('sanitizes bad values', () => {
    const s = sanitizeSettings({ effectsVolume: 4, latencyOffsetMs: -999, difficulty: 'insane' as never, reducedMotion: 'yes' as never });
    expect(s.effectsVolume).toBe(1);
    expect(s.latencyOffsetMs).toBe(-200);
    expect(s.difficulty).toBe(DEFAULT_SETTINGS.difficulty);
    expect(s.reducedMotion).toBe(false);
    expect(sanitizeSettings({ difficulty: 'medium' as never }).difficulty).toBe('advanced');
  });

  it('migrates stage 1–2 settings: stage 3 input fields get defaults', async () => {
    const old = { reducedMotion: true, colorBlind: false, effectsVolume: 0.5, musicVolume: 0.8, latencyOffsetMs: 30, difficulty: 'hard', highwayTheme: 'neon' };
    const s = migrateStoredSettings(old);
    expect(s).toMatchObject({ reducedMotion: true, latencyOffsetMs: 30, difficulty: 'pro', inputMode: 'tap', micSensitivity: DEFAULT_SETTINGS.micSensitivity, headphonesConfirmed: false, calibrated: false });
    expect(s.micDeviceId).toBeUndefined();
    expect(migrateStoredSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(migrateStoredSettings('junk')).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps stage 3 values, drops bad ones, never restores the headphones confirmation', async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, inputMode: 'mic', micDeviceId: 'abc', micSensitivity: 0.8, headphonesConfirmed: true, calibrated: true });
    await closeDB();
    const s = await loadSettings();
    expect(s).toMatchObject({ inputMode: 'mic', micDeviceId: 'abc', micSensitivity: 0.8, calibrated: true, headphonesConfirmed: false });
    const bad = sanitizeSettings({ inputMode: 'kazoo' as never, micSensitivity: 7, micDeviceId: '' , calibrated: 'yes' as never });
    expect(bad).toMatchObject({ inputMode: 'tap', micSensitivity: 1, calibrated: false });
    expect('micDeviceId' in bad).toBe(false);
  });
});

describe('progress', () => {
  it('starts empty; completing the tutorial awards its achievement once', async () => {
    expect(await loadProgress()).toEqual({ tutorialComplete: false, achievements: [] });
    const first = await completeTutorial();
    expect(first.newAchievement).toBe(true);
    expect(first.progress).toEqual({ tutorialComplete: true, achievements: ['tutorial-complete'] });
    expect(ACHIEVEMENT_LABELS['tutorial-complete']).toBe('Tutorial complete');
    const again = await completeTutorial();
    expect(again.newAchievement).toBe(false);
    await closeDB();
    expect((await loadProgress()).achievements).toEqual(['tutorial-complete']);
    // Settings still load fine next to the progress record.
    expect((await loadSettings()).micSensitivity).toBeGreaterThanOrEqual(0);
  });

  it('sanitizes stored progress', () => {
    expect(sanitizeProgress({ tutorialComplete: 'yes', achievements: ['a', 3, 'a'] })).toEqual({ tutorialComplete: false, achievements: ['a'] });
    expect(sanitizeProgress(undefined)).toEqual({ tutorialComplete: false, achievements: [] });
  });
});

describe('isQuotaError', () => {
  it('recognises the common shapes', () => {
    expect(isQuotaError(new DOMException('x', 'QuotaExceededError'))).toBe(true);
    expect(isQuotaError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true);
    expect(isQuotaError(new Error('x'))).toBe(false);
    expect(isQuotaError(null)).toBe(false);
  });
});
