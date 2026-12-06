import { describe, expect, it, vi } from 'vitest';
import type { Chart, ChordEvent, Difficulty, LevelChart, SongRecord } from '../types';

const level = (difficulty: Difficulty, chords: ChordEvent[] = []): LevelChart => ({ difficulty, chords, strums: [] });
vi.mock('../analysis/difficulty', () => ({
  buildAllLevels: vi.fn((chords: ChordEvent[]) => ({ beginner: level('beginner', chords), advanced: level('advanced', chords), pro: level('pro', chords) })),
}));
import { applyReanalysis, migrateChartEditFields, migrateSong, needsReanalysis } from './migrate';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });
const levels = (chords: ChordEvent[]) => ({ beginner: level('beginner', chords), advanced: level('advanced', chords), pro: level('pro', chords) });

function chart(chords: ChordEvent[], extra: Partial<Chart> = {}): Chart {
  return { chords, beat: { bpm: 120, beats: [0, 0.5, 1], confidence: 0.9 }, duration: 8, levels: levels(chords), version: 1, ...extra };
}
function song(c: Chart): SongRecord {
  return { id: 's', source: 'file', title: 'S', chart: c, createdAt: 1, best: { beginner: { score: 10, accuracy: 0.5, grade: 'B', stars: 2, maxCombo: 3, at: 1 } } };
}

const AUTO_V1 = [ev(0, 4, 'C'), ev(4, 4, 'G')];
const USER = [ev(0, 2, 'C'), ev(2, 2, 'Am'), ev(4, 4, 'G')];
const AUTO_V2 = [ev(0, 4, 'Cmaj7'), ev(4, 4, 'G7')];

describe('re-analysis never overwrites a user-edited chart', () => {
  it('replaces an unedited chart with the fresh analysis', () => {
    const fresh = chart(AUTO_V2, { version: 2, beat: { bpm: 100, beats: [0, 0.6], confidence: 0.8 } });
    const out = applyReanalysis(song(chart(AUTO_V1)), fresh);
    expect(out.chart.chords).toEqual(AUTO_V2);
    expect(out.chart.version).toBe(2);
    expect(out.chart.beat.bpm).toBe(100);
    expect(out.chart).toMatchObject({ edited: false, source: 'auto' });
  });

  it('keeps user chords, levels and beat grid; refreshes autoChords and version only', () => {
    const edited = chart(USER, { edited: true, source: 'user', autoChords: AUTO_V1, editedAt: 5 });
    const fresh = chart(AUTO_V2, { version: 2, beat: { bpm: 100, beats: [0, 0.6], confidence: 0.8 } });
    const out = applyReanalysis(song(edited), fresh);
    expect(out.chart.chords).toEqual(USER);
    expect(out.chart.levels).toEqual(edited.levels);
    expect(out.chart.beat).toEqual(edited.beat);
    expect(out.chart.autoChords).toEqual(AUTO_V2);
    expect(out.chart).toMatchObject({ edited: true, source: 'user', version: 2, editedAt: 5 });
    expect(out.best).toEqual(song(edited).best);
    expect(needsReanalysis(out.chart, 2)).toBe(false);
  });

  it('sheet-derived charts are protected too', () => {
    const edited = chart(USER, { edited: true, source: 'sheet', autoChords: AUTO_V1 });
    const out = applyReanalysis(song(edited), chart(AUTO_V2, { version: 2 }));
    expect(out.chart.chords).toEqual(USER);
    expect(out.chart.source).toBe('sheet');
  });

  it('needsReanalysis compares the stored analysis version', () => {
    expect(needsReanalysis(chart(AUTO_V1), 2)).toBe(true);
    expect(needsReanalysis(chart(AUTO_V1, { version: 2 }), 2)).toBe(false);
    expect(needsReanalysis({ ...chart(AUTO_V1), version: undefined as unknown as number }, 1)).toBe(true);
  });
});

describe('chord-editor fields migration', () => {
  it('old charts become { edited: false, source: auto }', () => {
    const m = migrateSong(song(chart(AUTO_V1)));
    expect(m?.chart).toMatchObject({ edited: false, source: 'auto' });
    expect(migrateSong(m!)).toBeNull(); // idempotent
  });

  it('fixes inconsistent fields and drops a broken autoChords', () => {
    expect(migrateChartEditFields(chart(USER, { edited: true }))).toMatchObject({ edited: true, source: 'user' });
    expect(migrateChartEditFields(chart(USER, { edited: true, source: 'auto' }))?.source).toBe('user');
    expect(migrateChartEditFields(chart(USER, { edited: false, source: 'sheet' }))?.source).toBe('auto');
    const broken = migrateChartEditFields(chart(USER, { edited: true, source: 'user', autoChords: 'nope' as unknown as ChordEvent[] }));
    expect(broken && 'autoChords' in broken).toBe(false);
    expect(migrateChartEditFields(chart(USER, { edited: true, source: 'sheet', autoChords: AUTO_V1 }))).toBeNull();
  });

  it('rebuilds missing levels from the USER chords of an edited chart', () => {
    const c = { ...chart(USER, { edited: true, source: 'user' as const, autoChords: AUTO_V1 }), levels: undefined as unknown as Chart['levels'] };
    const m = migrateSong(song(c))!;
    expect(m.chart.levels.pro.chords).toEqual(USER);
    expect(m.chart.chords).toEqual(USER);
  });
});
