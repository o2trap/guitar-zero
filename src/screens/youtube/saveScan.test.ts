// @vitest-environment node
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chart, ChordEvent, Difficulty, LevelChart } from '../../types';

const level = (difficulty: Difficulty, chords: ChordEvent[] = []): LevelChart => ({ difficulty, chords, strums: [] });
const levelsOf = (chords: ChordEvent[]) => ({ beginner: level('beginner', chords), advanced: level('advanced', chords), pro: level('pro', chords) });
vi.mock('../../analysis/difficulty', () => ({ buildAllLevels: vi.fn((chords: ChordEvent[]) => levelsOf(chords)) }));

import { closeDB, getSong, loadReanalysisMeta, putSong } from '../../storage/db';
import { upgradeKind } from '../../storage/reanalysis';
import { saveYouTubeScan } from './saveScan';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });
const chart = (chords: ChordEvent[], version: number, extra: Partial<Chart> = {}): Chart => ({
  chords,
  beat: { bpm: 100, beats: [0, 0.6], confidence: 0.8 },
  duration: 8,
  levels: levelsOf(chords),
  version,
  ...extra,
});
const USER = [ev(0, 4, 'Am'), ev(4, 4, 'F')];
const OLD = [ev(0, 8, 'C')];
const NEW = [ev(0, 4, 'Cmaj7'), ev(4, 4, 'G7')];
const best = { score: 500, accuracy: 0.7, grade: 'B' as const, stars: 3, maxCombo: 9, at: 10 };

beforeEach(async () => {
  await closeDB();
  globalThis.indexedDB = new IDBFactory();
});

describe('YouTube scan results', () => {
  it('a new video is added as a song', async () => {
    const r = await saveYouTubeScan('dQw4w9WgXcQ', chart(NEW, 2), 'Artist - Title', 77);
    expect(r).toEqual({ songId: 'yt:dQw4w9WgXcQ' });
    const rec = (await getSong('yt:dQw4w9WgXcQ'))!;
    expect(rec).toMatchObject({ source: 'youtube', title: 'Title', artist: 'Artist', createdAt: 77 });
    expect(rec.chart.chords).toEqual(NEW);
  });

  it('a rescan of an outdated, edited song keeps the edits, title and scores (applyReanalysis)', async () => {
    await putSong({
      id: 'yt:abcdefghijk',
      source: 'youtube',
      title: 'My name for it',
      chart: chart(USER, 1, { edited: true, source: 'user', autoChords: OLD }),
      createdAt: 5,
      best: { pro: best },
    });
    expect(upgradeKind((await getSong('yt:abcdefghijk'))!, 2)).toBe('youtube');
    const r = await saveYouTubeScan('abcdefghijk', chart(NEW, 2), 'Some - Other title');
    expect(r).toEqual({ songId: 'yt:abcdefghijk', outcome: 'auto-only' });
    const rec = (await getSong('yt:abcdefghijk'))!;
    expect(rec.title).toBe('My name for it');
    expect(rec.createdAt).toBe(5);
    expect(rec.best.pro).toEqual(best);
    expect(rec.chart.chords).toEqual(USER);
    expect(rec.chart.autoChords).toEqual(NEW);
    expect(rec.chart.version).toBe(2);
    expect(upgradeKind(rec, 2)).toBeNull();
    expect((await loadReanalysisMeta())['yt:abcdefghijk']).toEqual({ reviewPending: true });
  });

  it('a rescan of an unedited song replaces its chart and marks old scores', async () => {
    await putSong({ id: 'yt:zzzzzzzzzzz', source: 'youtube', title: 'T', chart: chart(OLD, 1), createdAt: 5, best: { beginner: best } });
    const r = await saveYouTubeScan('zzzzzzzzzzz', chart(NEW, 2), 'x', 1000);
    expect(r.outcome).toBe('replaced');
    expect((await getSong('yt:zzzzzzzzzzz'))!.chart.chords).toEqual(NEW);
    expect((await loadReanalysisMeta())['yt:zzzzzzzzzzz']).toEqual({ chartReplacedAt: 1000 });
  });
});
