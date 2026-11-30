// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type SongRecord } from '../types';
import {
  closeDB,
  countSongs,
  deleteAllSongs,
  deleteSong,
  getSong,
  isQuotaError,
  listSongs,
  loadSettings,
  putSong,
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
    expect(await saveBest('s', 'easy', best)).toBe(true);
    expect(await saveBest('s', 'easy', { ...best, score: 500 })).toBe(false);
    expect(await saveBest('s', 'easy', { ...best, score: 1500 })).toBe(true);
    expect(await saveBest('missing', 'easy', best)).toBe(false);
    const rec = await getSong('s');
    expect(rec?.best.easy?.score).toBe(1500);
    expect(rec?.best.hard).toBeUndefined();
  });
});

describe('settings', () => {
  it('returns defaults when empty, persists changes', async () => {
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
    await saveSettings({ ...DEFAULT_SETTINGS, latencyOffsetMs: 40, difficulty: 'hard' });
    await closeDB();
    const s = await loadSettings();
    expect(s.latencyOffsetMs).toBe(40);
    expect(s.difficulty).toBe('hard');
  });

  it('sanitizes bad values', () => {
    const s = sanitizeSettings({ effectsVolume: 4, latencyOffsetMs: -999, difficulty: 'insane' as never, reducedMotion: 'yes' as never });
    expect(s.effectsVolume).toBe(1);
    expect(s.latencyOffsetMs).toBe(-200);
    expect(s.difficulty).toBe(DEFAULT_SETTINGS.difficulty);
    expect(s.reducedMotion).toBe(false);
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
