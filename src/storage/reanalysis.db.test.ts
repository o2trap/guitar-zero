// @vitest-environment node
/**
 * Re-analysis end to end through IndexedDB (fake-indexeddb): the real storage functions and the
 * real queue wiring (`realQueueDeps`), with the decoder and analysis worker mocked.
 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisProgress, Chart, ChordEvent, Difficulty, LevelChart, SongRecord } from '../types';

const level = (difficulty: Difficulty, chords: ChordEvent[] = []): LevelChart => ({ difficulty, chords, strums: [] });
const levelsOf = (chords: ChordEvent[]) => ({ beginner: level('beginner', chords), advanced: level('advanced', chords), pro: level('pro', chords) });

vi.mock('../analysis/difficulty', () => ({ buildAllLevels: vi.fn((chords: ChordEvent[]) => levelsOf(chords)) }));
vi.mock('../audio/decode', () => ({ decodeFile: vi.fn(async () => ({ decoded: true })) }));
type Pending = { resolve: (c: Chart) => void; reject: (e: unknown) => void; onProgress?: (p: AnalysisProgress) => void };
const pending: Pending[] = [];
vi.mock('../analysis/client', () => ({
  analyzeAudio: vi.fn(
    (_buf: unknown, onProgress: ((p: AnalysisProgress) => void) | undefined, opts: { signal?: AbortSignal }) =>
      new Promise<Chart>((resolve, reject) => {
        opts.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        pending.push({ resolve, reject, onProgress });
      }),
  ),
}));

import { closeDB, commitReanalysis, deleteAllSongs, deleteSong, getSong, loadReanalysisMeta, putSong, saveBest } from './db';
import { isOldChartBest, MAX_ATTEMPTS } from './reanalysis';
import { ReanalysisQueue } from './reanalysisQueue';
import { ANALYSIS_VERSION, realQueueDeps } from './reanalysisService';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });
const OLD_AUTO = [ev(0, 4, 'C'), ev(4, 4, 'G')];
const NEW_AUTO = [ev(0, 4, 'Cmaj7'), ev(4, 4, 'G7')];
const USER = [ev(0, 2, 'C'), ev(2, 2, 'Am'), ev(4, 4, 'G')];

function chart(chords: ChordEvent[], version: number, extra: Partial<Chart> = {}): Chart {
  return { chords, beat: { bpm: 120, beats: [0, 0.5, 1], confidence: 0.9 }, duration: 8, levels: levelsOf(chords), version, ...extra };
}
function song(id: string, c: Chart, extra: Partial<SongRecord> = {}): SongRecord {
  return {
    id,
    source: 'file',
    title: `Song ${id}`,
    chart: c,
    audio: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
    createdAt: 1,
    best: { beginner: { score: 1234, accuracy: 0.8, grade: 'A', stars: 4, maxCombo: 20, at: 1000 } },
    ...extra,
  };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
async function settle(n = 10) {
  for (let i = 0; i < n; i++) await tick();
}

let now = 50_000;
const queues: ReanalysisQueue[] = [];
function newQueue(): ReanalysisQueue {
  const q = new ReanalysisQueue({ ...realQueueDeps, now: () => now });
  queues.push(q);
  return q;
}

beforeEach(async () => {
  await closeDB();
  globalThis.indexedDB = new IDBFactory();
  pending.length = 0;
  now = 50_000;
});
afterEach(() => {
  queues.splice(0).forEach((q) => q.dispose());
});

describe('re-analysis through storage', () => {
  it('a user-edited chart keeps its chords, beat grid, levels and scores; only autoChords + version change', async () => {
    const edited = chart(USER, 1, { edited: true, source: 'user', autoChords: OLD_AUTO, editedAt: 7 });
    await putSong(song('e', edited));
    const q = newQueue();
    await q.refresh();
    await settle();
    expect(pending).toHaveLength(1);
    pending[0].onProgress?.({ stage: 'chroma', progress: 0.5 });
    expect(q.getSnapshot().jobs.e).toEqual({ state: 'running', progress: 0.55 });
    pending[0].resolve(chart(NEW_AUTO, ANALYSIS_VERSION, { beat: { bpm: 90, beats: [0, 0.66], confidence: 0.5 } }));
    await settle();

    const rec = (await getSong('e'))!;
    expect(rec.chart.chords).toEqual(USER);
    expect(rec.chart.levels).toEqual(levelsOf(USER));
    expect(rec.chart.beat.bpm).toBe(120);
    expect(rec.chart.autoChords).toEqual(NEW_AUTO);
    expect(rec.chart).toMatchObject({ edited: true, source: 'user', version: ANALYSIS_VERSION, editedAt: 7 });
    expect(rec.best.beginner?.score).toBe(1234);
    expect((await loadReanalysisMeta()).e).toEqual({ reviewPending: true });

    // App restart: nothing left to do.
    await closeDB();
    const q2 = newQueue();
    await q2.refresh();
    await settle();
    expect(q2.getSnapshot().jobs).toEqual({});
    expect(q2.getSnapshot().meta.e?.reviewPending).toBe(true);
  });

  it('chords edited while the analysis ran are respected (the record is re-read on commit)', async () => {
    await putSong(song('r', chart(OLD_AUTO, 1)));
    const q = newQueue();
    await q.refresh();
    await settle();
    // The player saves an edit meanwhile.
    await putSong(song('r', chart(USER, 1, { edited: true, source: 'user', autoChords: OLD_AUTO })));
    pending[0].resolve(chart(NEW_AUTO, ANALYSIS_VERSION));
    await settle();
    const rec = (await getSong('r'))!;
    expect(rec.chart.chords).toEqual(USER);
    expect(rec.chart.autoChords).toEqual(NEW_AUTO);
  });

  it('an unedited chart is replaced (levels rebuilt), best scores kept and marked "old chart"', async () => {
    await putSong(song('u', chart(OLD_AUTO, 1)));
    const q = newQueue();
    await q.refresh();
    await settle();
    pending[0].resolve(chart(NEW_AUTO, ANALYSIS_VERSION));
    await settle();
    const rec = (await getSong('u'))!;
    expect(rec.chart.chords).toEqual(NEW_AUTO);
    expect(rec.chart.levels.pro.chords).toEqual(NEW_AUTO);
    expect(rec.chart).toMatchObject({ version: ANALYSIS_VERSION, edited: false, source: 'auto' });
    const meta = await loadReanalysisMeta();
    expect(meta.u).toEqual({ chartReplacedAt: now });
    expect(isOldChartBest(rec.best.beginner, meta.u)).toBe(true);
    // A new best on the new chart isn't "old".
    await saveBest('u', 'beginner', { score: 9999, accuracy: 1, grade: 'S', stars: 5, maxCombo: 50, at: now + 1 });
    expect(isOldChartBest((await getSong('u'))!.best.beginner, meta.u)).toBe(false);
  });

  it('a failure leaves the old chart intact, persists the back-off across restarts, and stops after MAX_ATTEMPTS', async () => {
    const original = song('f', chart(OLD_AUTO, 1));
    await putSong(original);
    let q = newQueue();
    await q.refresh();
    await settle();
    pending[0].reject(new Error('Analysis worker failed to start'));
    await settle();
    let rec = (await getSong('f'))!;
    expect(rec.chart.chords).toEqual(OLD_AUTO);
    expect(rec.chart.version).toBe(1);
    expect((await loadReanalysisMeta()).f).toMatchObject({ failVersion: ANALYSIS_VERSION, attempts: 1, lastError: 'Analysis worker failed to start' });

    // Restart before the back-off ends: not retried.
    q.dispose();
    await closeDB();
    q = newQueue();
    await q.refresh();
    await settle();
    expect(pending.filter((p) => p !== pending[0])).toHaveLength(0);

    // Keep failing after each back-off until the cap.
    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      now = (await loadReanalysisMeta()).f.retryAt! + 1;
      await q.refresh();
      await settle();
      pending.at(-1)!.reject(new Error('still failing'));
      await settle();
    }
    expect(pending).toHaveLength(MAX_ATTEMPTS);
    now += 1e10;
    await q.refresh();
    await settle();
    expect(pending).toHaveLength(MAX_ATTEMPTS);
    rec = (await getSong('f'))!;
    expect(rec.chart).toMatchObject(original.chart);
  });

  it('removing songs removes their bookkeeping', async () => {
    await putSong(song('a', chart(OLD_AUTO, 1)));
    await putSong(song('b', chart(OLD_AUTO, 1)));
    await commitReanalysis('a', chart(NEW_AUTO, ANALYSIS_VERSION));
    await commitReanalysis('b', chart(NEW_AUTO, ANALYSIS_VERSION));
    expect(Object.keys(await loadReanalysisMeta()).sort()).toEqual(['a', 'b']);
    await deleteSong('a');
    expect(Object.keys(await loadReanalysisMeta())).toEqual(['b']);
    await deleteAllSongs();
    expect(await loadReanalysisMeta()).toEqual({});
    expect(await commitReanalysis('gone', chart(NEW_AUTO, ANALYSIS_VERSION))).toBeNull();
  });
});
