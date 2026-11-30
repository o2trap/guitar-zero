import { describe, expect, it } from 'vitest';
import { formatLevelStats, levelStats } from './levelStats';
import { overallProgress } from './analyzeProgress';

describe('levelStats', () => {
  it('counts distinct chords, strums and rate', () => {
    const s = levelStats({
      difficulty: 'beginner',
      chords: [
        { time: 0, duration: 2, chord: 'C' },
        { time: 2, duration: 2, chord: 'G' },
        { time: 4, duration: 2, chord: 'C' },
        { time: 6, duration: 1, chord: 'N' },
      ],
      strums: [0, 1, 2, 3, 4, 5].map((time) => ({ time, chord: 'C', isChange: false })),
    });
    expect(s).toEqual({ chords: 2, strums: 6, perSecond: 1.2 });
    expect(formatLevelStats(s)).toBe('2 chords · 6 strums · ~1.2 strums/s');
  });
  it('handles missing / tiny levels', () => {
    expect(levelStats(undefined)).toEqual({ chords: 0, strums: 0, perSecond: 0 });
    expect(formatLevelStats({ chords: 1, strums: 1, perSecond: 0 })).toBe('1 chord · 1 strum');
  });
});

describe('analyze progress', () => {
  it('maps analysis progress into 15..95%', () => {
    expect(overallProgress({ stage: 'beats', progress: 0 })).toBeCloseTo(0.15);
    expect(overallProgress({ stage: 'done', progress: 1 })).toBeCloseTo(0.95);
    expect(overallProgress({ stage: 'chords', progress: 9 })).toBeCloseTo(0.95);
  });
});
