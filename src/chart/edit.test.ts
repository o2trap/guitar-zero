import { describe, expect, it, vi } from 'vitest';
import type { Chart, ChordEvent, Difficulty, LevelChart, SongRecord } from '../types';

const level = (difficulty: Difficulty, chords: ChordEvent[] = []): LevelChart => ({ difficulty, chords, strums: [] });
const build = vi.fn((chords: ChordEvent[]) => ({ beginner: level('beginner', chords), advanced: level('advanced', chords), pro: level('pro', chords) }));
vi.mock('../analysis/difficulty', () => ({ buildAllLevels: (...a: [ChordEvent[]]) => build(...a) }));
import { applyChordEdit, automaticChords, hasAutomaticChords, hasBestScores } from './edit';
import { beatGrid, mergeSame, toTrack } from './track';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });
const AUTO = [ev(0, 4, 'C'), ev(4, 4, 'G')];
function song(extra: Partial<Chart> = {}): SongRecord {
  const chart: Chart = { chords: AUTO, beat: { bpm: 120, beats: [0, 0.5], confidence: 1 }, duration: 8, levels: build(AUTO), version: 1, ...extra };
  return { id: 'x', source: 'file', title: 'X', chart, createdAt: 1, best: { pro: { score: 5, accuracy: 1, grade: 'S', stars: 5, maxCombo: 1, at: 1 } } };
}

describe('applyChordEdit', () => {
  it('saves user chords, keeps the automatic ones, rebuilds levels, clears scores unless kept', () => {
    const chords = [ev(0, 2, 'C'), ev(2, 2, 'Am'), ev(4, 4, 'G')];
    const out = applyChordEdit(song(), chords, 'user', { keepScores: false, now: 42 });
    expect(out.chart).toMatchObject({ chords, edited: true, source: 'user', autoChords: AUTO, editedAt: 42 });
    expect(out.chart.levels.pro.chords).toEqual(chords);
    expect(out.best).toEqual({});
    expect(applyChordEdit(song(), chords, 'user', { keepScores: true }).best).toEqual(song().best);
  });

  it('an edit starting from automatic chords is saved as "user"; sheets as "sheet"', () => {
    expect(applyChordEdit(song(), [ev(0, 8, 'D')], 'auto', { keepScores: true }).chart.source).toBe('user');
    expect(applyChordEdit(song(), [ev(0, 8, 'D')], 'sheet', { keepScores: true }).chart.source).toBe('sheet');
  });

  it('re-editing keeps the ORIGINAL automatic chords', () => {
    const once = applyChordEdit(song(), [ev(0, 8, 'D')], 'user', { keepScores: true });
    const twice = applyChordEdit(once, [ev(0, 8, 'E')], 'user', { keepScores: true });
    expect(twice.chart.autoChords).toEqual(AUTO);
    expect(automaticChords(twice.chart)).toEqual(AUTO);
  });

  it('saving the automatic chords again (reset) marks the chart unedited', () => {
    const edited = applyChordEdit(song(), [ev(0, 8, 'D')], 'user', { keepScores: true });
    const reset = applyChordEdit(edited, [ev(0, 2, 'C'), ev(2, 2, 'C'), ev(4, 4, 'G')], 'auto', { keepScores: true });
    expect(reset.chart).toMatchObject({ chords: AUTO, edited: false, source: 'auto' });
    expect(reset.chart.editedAt).toBeUndefined();
  });

  it('helpers', () => {
    expect(hasAutomaticChords(song().chart)).toBe(true);
    expect(hasAutomaticChords({ ...song().chart, edited: true })).toBe(false);
    expect(hasBestScores(song())).toBe(true);
    expect(hasBestScores({ ...song(), best: {} })).toBe(false);
  });
});

describe('track helpers', () => {
  it('toTrack fills gaps with N, clips overlaps and absorbs slivers', () => {
    expect(toTrack([ev(1, 2, 'C'), ev(2.5, 2, 'G'), ev(6, 0.01, 'D')], 8)).toEqual([ev(0, 1, 'N'), ev(1, 2, 'C'), ev(3, 1.5, 'G'), ev(4.5, 3.5, 'N')]);
    expect(toTrack([], 4)).toEqual([ev(0, 4, 'N')]);
  });

  it('mergeSame merges equal neighbours', () => {
    expect(mergeSame([ev(0, 1, 'C'), ev(1, 1, 'C'), ev(2, 1, 'G')])).toEqual([ev(0, 2, 'C'), ev(2, 1, 'G')]);
  });

  it('beatGrid uses tracked beats or synthesises from the bpm', () => {
    expect(beatGrid({ bpm: 120, beats: [1, 0.5, 9], confidence: 1 }, 4)).toEqual([0.5, 1]);
    expect(beatGrid({ bpm: 60, beats: [], confidence: 0 }, 3)).toEqual([0, 1, 2, 3]);
    expect(beatGrid({ bpm: 0, beats: [0.25], confidence: 0 }, 1)).toEqual([0.25, 0.75]);
  });
});
