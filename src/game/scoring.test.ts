import { describe, expect, it } from 'vitest';
import {
  BASE_POINTS,
  ScoreKeeper,
  gradeFor,
  judge,
  judgeStrum,
  missedStrum,
  multiplierFor,
  overallAccuracy,
  starsFor,
  windowsFor,
} from './scoring';
import type { Judgement } from '../types';

describe('windowsFor', () => {
  it('gets tighter with difficulty', () => {
    const e = windowsFor('beginner');
    const m = windowsFor('advanced');
    const h = windowsFor('pro');
    expect(e).toEqual({ perfect: 0.15, good: 0.3 });
    expect(m).toEqual({ perfect: 0.09, good: 0.18 });
    expect(h).toEqual({ perfect: 0.05, good: 0.11 });
    for (const w of [e, m, h]) expect(w.perfect).toBeLessThan(w.good);
  });
  it('returns a copy', () => {
    windowsFor('beginner').perfect = 99;
    expect(windowsFor('beginner').perfect).toBe(0.15);
  });
});

describe('judge', () => {
  const w = windowsFor('pro');
  it('handles boundaries inclusively, early and late', () => {
    expect(judge(0, w)).toBe('perfect');
    expect(judge(0.05, w)).toBe('perfect');
    expect(judge(-0.05, w)).toBe('perfect');
    expect(judge(0.0501, w)).toBe('good');
    expect(judge(-0.11, w)).toBe('good');
    expect(judge(0.11, w)).toBe('good');
    expect(judge(0.1101, w)).toBe('miss');
    expect(judge(-0.5, w)).toBe('miss');
  });
  it('treats non-finite as miss', () => {
    expect(judge(Number.NaN, w)).toBe('miss');
  });
});

describe('multiplier', () => {
  it('steps at 10 / 25 / 50', () => {
    expect(multiplierFor(0)).toBe(1);
    expect(multiplierFor(9)).toBe(1);
    expect(multiplierFor(10)).toBe(2);
    expect(multiplierFor(24)).toBe(2);
    expect(multiplierFor(25)).toBe(4);
    expect(multiplierFor(49)).toBe(4);
    expect(multiplierFor(50)).toBe(8);
    expect(multiplierFor(500)).toBe(8);
  });
});

describe('grades and stars', () => {
  it('grades', () => {
    expect(gradeFor(1)).toBe('S');
    expect(gradeFor(0.95)).toBe('S');
    expect(gradeFor(0.9499)).toBe('A');
    expect(gradeFor(0.85)).toBe('A');
    expect(gradeFor(0.7)).toBe('B');
    expect(gradeFor(0.69)).toBe('C');
    expect(gradeFor(0)).toBe('C');
  });
  it('stars 1..5', () => {
    expect(starsFor(1)).toBe(5);
    expect(starsFor(0.9)).toBe(4);
    expect(starsFor(0.75)).toBe(3);
    expect(starsFor(0.5)).toBe(2);
    expect(starsFor(0.1)).toBe(1);
    expect(starsFor(0)).toBe(1);
  });
});

describe('ScoreKeeper', () => {
  it('awards base points and applies the multiplier from the hit that reaches the threshold', () => {
    const sk = new ScoreKeeper(100, 'advanced');
    const r1 = sk.register('perfect');
    expect(r1).toMatchObject({ points: 100, combo: 1, multiplier: 1 });
    expect(sk.register('good')).toMatchObject({ points: 50, combo: 2, multiplier: 1 });
    for (let i = 3; i <= 9; i++) sk.register('perfect');
    const r10 = sk.register('perfect');
    expect(r10).toMatchObject({ combo: 10, multiplier: 2, points: 200, multiplierUp: true });
    for (let i = 11; i <= 24; i++) sk.register('perfect');
    expect(sk.register('perfect')).toMatchObject({ combo: 25, multiplier: 4, points: 400 });
    for (let i = 26; i <= 49; i++) sk.register('perfect');
    expect(sk.register('good')).toMatchObject({ combo: 50, multiplier: 8, points: 400 });
    expect(sk.maxCombo).toBe(50);
  });

  it('miss scores 0 and resets combo', () => {
    const sk = new ScoreKeeper(10, 'beginner');
    for (let i = 0; i < 12; i++) sk.register('perfect');
    expect(sk.multiplier).toBe(2);
    const r = sk.register('miss');
    expect(r).toMatchObject({ points: 0, combo: 0, multiplier: 1 });
    expect(sk.combo).toBe(0);
    expect(sk.maxCombo).toBe(12);
    expect(sk.register('perfect').points).toBe(BASE_POINTS.perfect);
  });

  it('crowd starts at 0.5, rises on hits, drops on misses, clamps to 0..1', () => {
    const sk = new ScoreKeeper(10, 'advanced');
    expect(sk.crowd).toBe(0.5);
    sk.register('perfect');
    expect(sk.crowd).toBeGreaterThan(0.5);
    const before = sk.crowd;
    sk.register('miss');
    expect(sk.crowd).toBeLessThan(before);
    for (let i = 0; i < 100; i++) sk.register('miss');
    expect(sk.crowd).toBe(0);
    for (let i = 0; i < 100; i++) sk.register('perfect');
    expect(sk.crowd).toBe(1);
  });

  it('summary: accuracy, grade, stars; unplayed events count as misses', () => {
    const sk = new ScoreKeeper(10, 'advanced');
    const seq: Judgement[] = ['perfect', 'perfect', 'perfect', 'perfect', 'perfect', 'perfect', 'good', 'good', 'miss'];
    seq.forEach((j) => sk.register(j));
    const s = sk.summary();
    expect(s.total).toBe(10);
    expect(s.perfect).toBe(6);
    expect(s.good).toBe(2);
    expect(s.miss).toBe(2);
    expect(s.strumAccuracy).toBeCloseTo((6 + 0.5 * 2) / 10);
    expect(s.accuracy).toBeCloseTo(s.strumAccuracy); // no change targets → strum only
    expect(s.changes).toMatchObject({ total: 0, clean: 0, missed: 0, accuracy: 1, chordChecked: false });
    expect(s.grade).toBe('B');
    expect(s.stars).toBe(3);
    expect(s.maxCombo).toBe(8);
    expect(s.score).toBe(sk.score);
  });

  it('all perfect → S / 5 stars; empty chart → 0 accuracy', () => {
    const sk = new ScoreKeeper(5, 'pro');
    for (let i = 0; i < 5; i++) sk.register('perfect');
    expect(sk.summary()).toMatchObject({ accuracy: 1, grade: 'S', stars: 5, miss: 0 });
    expect(new ScoreKeeper(0, 'pro').summary()).toMatchObject({ accuracy: 0, total: 0, grade: 'C' });
  });

  describe('Zero Mode', () => {
    it('fills with streaks, activates when full, doubles points, then drains', () => {
      const sk = new ScoreKeeper(200, 'advanced', { zeroDurationEvents: 4 });
      expect(sk.activateZero()).toBe(false);
      let n = 0;
      while (sk.zeroMeter < 1 && n < 100) { sk.register('perfect'); n++; }
      expect(sk.zeroMeter).toBe(1);
      expect(n).toBeLessThan(30);
      expect(sk.canActivateZero).toBe(true);
      expect(sk.activateZero()).toBe(true);
      expect(sk.isZeroActive).toBe(true);
      expect(sk.activateZero()).toBe(false);
      const mult = multiplierFor(sk.combo + 1);
      const r = sk.register('perfect');
      expect(r.points).toBe(100 * mult * 2);
      expect(r.zeroActive).toBe(true);
      expect(sk.zeroMeter).toBeCloseTo(3 / 4);
      sk.register('miss');
      sk.register('good');
      const last = sk.register('perfect');
      expect(last.zeroActive).toBe(false);
      expect(sk.isZeroActive).toBe(false);
      expect(sk.zeroMeter).toBe(0);
      const after = sk.register('perfect');
      expect(after.points).toBe(100 * after.multiplier);
    });

    it('miss drains the meter when inactive', () => {
      const sk = new ScoreKeeper(50, 'beginner');
      for (let i = 0; i < 5; i++) sk.register('perfect');
      const m = sk.zeroMeter;
      sk.register('miss');
      expect(sk.zeroMeter).toBeCloseTo(Math.max(0, m - 0.1));
    });
  });

  it('reset clears state', () => {
    const sk = new ScoreKeeper(5, 'beginner');
    sk.register('perfect');
    sk.reset();
    expect(sk.score).toBe(0);
    expect(sk.crowd).toBe(0.5);
    expect(sk.judgedCount).toBe(0);
  });
});

describe('two-track scoring (strums + chord changes)', () => {
  const W = windowsFor('advanced');
  const change = (delta: number, chordOk?: boolean) => judgeStrum(delta, W, true, chordOk);
  const strum = (delta: number, chordOk?: boolean) => judgeStrum(delta, W, false, chordOk);

  it('judgeStrum: chordOk undefined / true / false', () => {
    expect(change(0)).toMatchObject({ judgement: 'perfect', change: 'clean', chordChecked: false });
    expect(change(0.15)).toMatchObject({ judgement: 'good', change: 'clean' });
    expect(change(0.5)).toMatchObject({ judgement: 'miss', change: 'missed' });
    expect(change(0, true)).toMatchObject({ judgement: 'perfect', change: 'clean', chordChecked: true });
    expect(change(0.5, true)).toMatchObject({ judgement: 'miss', change: 'missed' });
    expect(change(0, false)).toMatchObject({ judgement: 'good', timing: 'perfect', change: 'missed', chordChecked: true });
    expect(strum(0, false)).toMatchObject({ judgement: 'good', change: null });
    expect(strum(0.5, false)).toMatchObject({ judgement: 'miss', change: null });
    expect(missedStrum(true)).toMatchObject({ judgement: 'miss', change: 'missed' });
  });

  it('clean change bonus: +150 on Perfect, +75 on Good, multiplied', () => {
    const sk = new ScoreKeeper([{ isChange: true }, { isChange: true }], 'advanced');
    const r1 = sk.register(change(0));
    expect(r1).toMatchObject({ strumPoints: 100, changePoints: 150, points: 250, change: 'clean' });
    expect(r1.callouts).toEqual({ strum: 'PERFECT', change: 'CLEAN CHANGE!' });
    const r2 = sk.register(change(0.15));
    expect(r2).toMatchObject({ strumPoints: 50, changePoints: 75, points: 125, combo: 2 });

    const big = new ScoreKeeper(100, 'advanced', { changeCount: 1 });
    for (let i = 0; i < 9; i++) big.register('perfect');
    const r10 = big.register(change(0));
    expect(r10).toMatchObject({ multiplier: 2, strumPoints: 200, changePoints: 300 });
  });

  it('wrong chord: strum Good, change Missed, combo broken, WRONG CHORD callout', () => {
    const sk = new ScoreKeeper([{ isChange: false }, { isChange: false }, { isChange: true }], 'advanced');
    sk.register(strum(0));
    sk.register(strum(0));
    const r = sk.register(change(0, false));
    expect(r).toMatchObject({ judgement: 'good', change: 'missed', strumPoints: 50, changePoints: 0, combo: 0, comboBroken: true, wrongChord: true });
    expect(r.callouts).toEqual({ strum: 'GOOD', change: 'WRONG CHORD' });
    expect(sk.maxCombo).toBe(3);
  });

  it('timing-missed change: MISS + MISSED CHANGE', () => {
    const sk = new ScoreKeeper([{ isChange: true }], 'beginner');
    const r = sk.register(missedStrum(true));
    expect(r.callouts).toEqual({ strum: 'MISS', change: 'MISSED CHANGE' });
    expect(r.points).toBe(0);
  });

  it('summary carries both tracks and weights 0.6 / 0.4', () => {
    // 10 strums, 4 of them changes.
    const strums = Array.from({ length: 10 }, (_, i) => ({ isChange: i % 3 === 0 }));
    const sk = new ScoreKeeper(strums, 'advanced');
    expect(sk.changeCount).toBe(4);
    sk.register(change(0, true)); // 0: perfect, clean
    sk.register(strum(0)); // 1
    sk.register(strum(0.15)); // 2: good
    sk.register(change(0, false)); // 3: good, missed (wrong chord)
    sk.register(strum(0)); // 4
    sk.register(strum(0)); // 5
    sk.register(change(0.15, true)); // 6: good, clean
    sk.register(strum(0)); // 7
    sk.register(strum(0)); // 8
    // 9 (change) never registered → strum miss + missed change
    const s = sk.summary();
    expect(s.perfect).toBe(6);
    expect(s.good).toBe(3);
    expect(s.miss).toBe(1);
    expect(s.strumAccuracy).toBeCloseTo(7.5 / 10);
    expect(s.changes).toEqual({ clean: 2, missed: 2, total: 4, accuracy: 0.5, chordChecked: true });
    expect(s.accuracy).toBeCloseTo(0.6 * 0.75 + 0.4 * 0.5);
    expect(s.grade).toBe('C');
    expect(s.stars).toBe(2);
  });

  it('tap mode summary: chordChecked false', () => {
    const sk = new ScoreKeeper([{ isChange: true }, { isChange: false }], 'pro');
    sk.register(judgeStrum(0, windowsFor('pro'), true));
    sk.register(judgeStrum(0, windowsFor('pro'), false));
    const s = sk.summary();
    expect(s.changes).toMatchObject({ clean: 1, total: 1, accuracy: 1, chordChecked: false });
    expect(s).toMatchObject({ accuracy: 1, grade: 'S', stars: 5 });
  });

  it('overallAccuracy weighting', () => {
    expect(overallAccuracy(1, 0, 5)).toBeCloseTo(0.6);
    expect(overallAccuracy(0, 1, 5)).toBeCloseTo(0.4);
    expect(overallAccuracy(0.8, 0, 0)).toBeCloseTo(0.8);
  });
});
