// @vitest-environment node
/** Re-picking the file of an outdated song (chart-only or not) upgrades it in place. */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chart, ChordEvent, Difficulty, LevelChart, SongRecord } from '../types';

const level = (difficulty: Difficulty, chords: ChordEvent[] = []): LevelChart => ({ difficulty, chords, strums: [] });
const levelsOf = (chords: ChordEvent[]) => ({ beginner: level('beginner', chords), advanced: level('advanced', chords), pro: level('pro', chords) });
vi.mock('../analysis/difficulty', () => ({ buildAllLevels: vi.fn((chords: ChordEvent[]) => levelsOf(chords)) }));
vi.mock('../audio/decode', () => ({ decodeFile: vi.fn(async () => ({})), hashFile: vi.fn(async () => 'hash-1') }));
const analyze = vi.fn<(...a: unknown[]) => Promise<Chart>>();
vi.mock('../analysis/client', () => ({ analyzeAudio: (...a: unknown[]) => analyze(...a) }));

import { ANALYSIS_VERSION } from '../analysis/essentiaAnalyzer';
import { closeDB, getSong, loadReanalysisMeta, putSong } from '../storage/db';
import { runAnalyzeJob, UPGRADE_FAILED_NOTICE, type JobProgress } from './analyzeJob';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });
const chart = (chords: ChordEvent[], version: number, extra: Partial<Chart> = {}): Chart => ({
  chords,
  beat: { bpm: 100, beats: [0, 0.6], confidence: 0.8 },
  duration: 8,
  levels: levelsOf(chords),
  version,
  ...extra,
});
const OLD = [ev(0, 8, 'C')];
const NEW = [ev(0, 4, 'Cmaj7'), ev(4, 4, 'G7')];
const USER = [ev(0, 4, 'Am'), ev(4, 4, 'F')];
const file = () => new File([new Uint8Array([1, 2, 3])], 'my song.wav', { type: 'audio/wav' });
const stored = (c: Chart, audio?: Blob): SongRecord => ({ id: 'hash-1', source: 'file', title: 'my song', chart: c, ...(audio ? { audio } : {}), createdAt: 1, best: {} });

beforeEach(async () => {
  await closeDB();
  globalThis.indexedDB = new IDBFactory();
  analyze.mockReset();
});

describe('re-picking the file of a stored song', () => {
  it('chart-only + outdated: re-attaches the audio and upgrades the chart (edits kept)', async () => {
    await putSong(stored(chart(USER, 1, { edited: true, source: 'user', autoChords: OLD })));
    analyze.mockResolvedValue(chart(NEW, ANALYSIS_VERSION));
    const progress: JobProgress[] = [];
    const r = await runAnalyzeJob(file(), (p) => progress.push(p));
    expect(r).toMatchObject({ songId: 'hash-1', reused: false, upgraded: 'auto-only' });
    expect(progress.some((p) => p.upgrade)).toBe(true);
    const rec = (await getSong('hash-1'))!;
    expect(rec.audio).toBeDefined();
    expect(rec.chart.chords).toEqual(USER);
    expect(rec.chart.autoChords).toEqual(NEW);
    expect(rec.chart.version).toBe(ANALYSIS_VERSION);
  });

  it('a current song is just reused (no analysis)', async () => {
    await putSong(stored(chart(NEW, ANALYSIS_VERSION), new Blob([new Uint8Array([1])])));
    const r = await runAnalyzeJob(file(), () => undefined);
    expect(r).toEqual({ songId: 'hash-1', reused: true, notice: undefined });
    expect(analyze).not.toHaveBeenCalled();
  });

  it('if the upgrade fails the old chart is kept, the song stays usable and the failure is recorded', async () => {
    await putSong(stored(chart(OLD, 1)));
    analyze.mockRejectedValue(new Error('worker died'));
    const r = await runAnalyzeJob(file(), () => undefined);
    expect(r).toEqual({ songId: 'hash-1', reused: true, notice: UPGRADE_FAILED_NOTICE });
    const rec = (await getSong('hash-1'))!;
    expect(rec.chart.chords).toEqual(OLD);
    expect(rec.chart.version).toBe(1);
    expect(rec.audio).toBeDefined();
    expect((await loadReanalysisMeta())['hash-1']).toMatchObject({ attempts: 1, lastError: 'worker died' });
  });
});
