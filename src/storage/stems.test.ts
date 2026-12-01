// @vitest-environment node
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Difficulty, LevelChart, SongRecord } from '../types';

const level = (difficulty: Difficulty): LevelChart => ({ difficulty, chords: [], strums: [] });
vi.mock('../analysis/difficulty', () => ({
  buildAllLevels: vi.fn(() => ({ beginner: level('beginner'), advanced: level('advanced'), pro: level('pro') })),
}));

import { closeDB, deleteAllSongs, deleteSong, getSong, listSongs, putSong } from './db';
import {
  backingUsage,
  deleteAllBackings,
  deleteBacking,
  getBacking,
  listBackings,
  loadModelNoticeAccepted,
  markStemsFailed,
  putBacking,
  saveModelNoticeAccepted,
  SongGoneError,
} from './stems';

const song = (id: string, extra: Partial<SongRecord> = {}): SongRecord => ({
  id,
  source: id.startsWith('yt:') ? 'youtube' : 'file',
  title: `Song ${id}`,
  chart: { chords: [], beat: { bpm: 100, beats: [], confidence: 0 }, duration: 10, levels: { beginner: level('beginner'), advanced: level('advanced'), pro: level('pro') }, version: 3 },
  createdAt: 1,
  best: { beginner: { score: 10, accuracy: 0.5, grade: 'C', stars: 1, maxCombo: 2, at: 1 } },
  ...extra,
});
const blob = (n: number, type = 'audio/wav') => new Blob([new Uint8Array(n)], { type });
const meta = { createdAt: 1000, engine: 'htdemucs_6s/wasm', sampleRate: 44100, duration: 10 };

beforeEach(async () => {
  await closeDB();
  globalThis.indexedDB = new IDBFactory();
});

describe('backing track storage', () => {
  it('stores a backing in its own store and marks the song ready (one transaction)', async () => {
    await putSong(song('a'));
    const rec = await putBacking('a', blob(1234), meta);
    expect(rec.stems).toEqual({ status: 'ready', backingKey: 'a', createdAt: 1000, engine: 'htdemucs_6s/wasm' });
    const stored = await getBacking('a');
    expect(stored?.meta).toEqual({ ...meta, bytes: 1234, mime: 'audio/wav' });
    expect(stored?.blob.size).toBe(1234);
    const again = (await getSong('a'))!;
    expect(again.stems?.status).toBe('ready');
    // Chart, scores, title untouched.
    expect(again.best.beginner?.score).toBe(10);
    expect(again.title).toBe('Song a');
  });

  it('refuses to store a backing for a song that was deleted meanwhile', async () => {
    await expect(putBacking('gone', blob(10), meta)).rejects.toBeInstanceOf(SongGoneError);
    expect(await getBacking('gone')).toBeUndefined();
  });

  it('deleting the song deletes its backing', async () => {
    await putSong(song('yt:abcdefghijk'));
    await putBacking('yt:abcdefghijk', blob(50), meta);
    await deleteSong('yt:abcdefghijk');
    expect(await getBacking('yt:abcdefghijk')).toBeUndefined();
    expect(await listBackings()).toEqual([]);
  });

  it('delete all songs clears the backings too', async () => {
    await putSong(song('a'));
    await putBacking('a', blob(5), meta);
    await deleteAllSongs();
    expect(await listBackings()).toEqual([]);
  });

  it('deleteBacking keeps the song and sets stems back to none', async () => {
    await putSong(song('a'));
    await putBacking('a', blob(5), meta);
    await deleteBacking('a');
    expect(await getBacking('a')).toBeUndefined();
    const rec = (await getSong('a'))!;
    expect(rec.stems).toEqual({ status: 'none' });
    expect(rec.best.beginner?.score).toBe(10);
  });

  it('lists sizes and deletes all backings, keeping every song', async () => {
    await putSong(song('a'));
    await putSong(song('b'));
    await putSong(song('c'));
    await putBacking('a', blob(100), meta);
    await putBacking('b', blob(250, 'audio/webm;codecs=opus'), meta);
    expect(await backingUsage()).toEqual({ count: 2, bytes: 350 });
    expect((await listBackings()).map((b) => [b.songId, b.meta.mime]).sort()).toEqual([
      ['a', 'audio/wav'],
      ['b', 'audio/webm;codecs=opus'],
    ]);
    await deleteAllBackings();
    expect(await backingUsage()).toEqual({ count: 0, bytes: 0 });
    const songs = await listSongs();
    expect(songs).toHaveLength(3);
    expect(songs.every((s) => !s.stems || s.stems.status === 'none')).toBe(true);
  });

  it('markStemsFailed only touches the stems field, and never downgrades a ready backing', async () => {
    await putSong(song('a'));
    await markStemsFailed('a', 'out of memory');
    expect((await getSong('a'))!.stems).toEqual({ status: 'failed', error: 'out of memory' });
    await putBacking('a', blob(5), meta);
    await markStemsFailed('a', 'second try failed');
    expect((await getSong('a'))!.stems?.status).toBe('ready');
    await expect(markStemsFailed('missing', 'x')).resolves.toBeUndefined();
  });

  it('remembers that the model notice was accepted', async () => {
    expect(await loadModelNoticeAccepted()).toBe(false);
    await saveModelNoticeAccepted(true);
    expect(await loadModelNoticeAccepted()).toBe(true);
  });
});

describe('DB v2 → v3 migration', () => {
  it('opens a v2 database, keeps its songs and adds the stems store', async () => {
    const old = await openDB('guitar-zero', 2, {
      upgrade(d) {
        const s = d.createObjectStore('songs', { keyPath: 'id' });
        s.createIndex('createdAt', 'createdAt');
        d.createObjectStore('settings');
      },
    });
    await old.put('songs', song('old'));
    old.close();
    const rec = await getSong('old');
    expect(rec?.title).toBe('Song old');
    expect(rec?.stems).toBeUndefined();
    await putBacking('old', blob(7), meta);
    expect((await getBacking('old'))?.meta.bytes).toBe(7);
  });
});
