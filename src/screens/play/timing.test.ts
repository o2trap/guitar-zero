import { describe, expect, it } from 'vitest';
import type { ChordEvent } from '../../types';
import {
  applyLatency,
  changeResult,
  beatPhaseAt,
  chordWindowAt,
  countdownDigit,
  inputSongTime,
  isComboMilestone,
  lastIndexAtOrBefore,
  loopJumpTarget,
  stepSpeed,
} from './timing';

describe('lastIndexAtOrBefore', () => {
  it('binary searches', () => {
    const xs = [0, 1, 2, 3];
    expect(lastIndexAtOrBefore(xs, -1)).toBe(-1);
    expect(lastIndexAtOrBefore(xs, 0)).toBe(0);
    expect(lastIndexAtOrBefore(xs, 2.5)).toBe(2);
    expect(lastIndexAtOrBefore(xs, 99)).toBe(3);
  });
});

describe('beatPhaseAt', () => {
  const beats = [1, 1.5, 2, 2.5];
  it('interpolates within beats', () => {
    expect(beatPhaseAt(beats, 1.25)).toBeCloseTo(0.5);
    expect(beatPhaseAt(beats, 2)).toBeCloseTo(0);
  });
  it('extrapolates outside', () => {
    expect(beatPhaseAt(beats, 0.75)).toBeCloseTo(0.5);
    expect(beatPhaseAt(beats, 2.75)).toBeCloseTo(0.5);
    expect(beatPhaseAt([], 0.25, 0.5)).toBeCloseTo(0.5);
  });
});

describe('chordWindowAt', () => {
  const ev: ChordEvent[] = [
    { time: 1, duration: 1, chord: 'C' },
    { time: 3, duration: 1, chord: 'G' },
  ];
  const times = ev.map((e) => e.time);
  it('finds current and next', () => {
    expect(chordWindowAt(ev, times, 0.5)).toMatchObject({ current: null, next: { chord: 'C' }, nextIn: 0.5 });
    expect(chordWindowAt(ev, times, 1.5)).toMatchObject({ current: { chord: 'C' }, next: { chord: 'G' } });
    expect(chordWindowAt(ev, times, 2.5).current).toBeNull();
    expect(chordWindowAt(ev, times, 5)).toMatchObject({ current: null, next: null, nextIn: Infinity });
  });
});

describe('input timing', () => {
  it('applies latency scaled by rate', () => {
    expect(applyLatency(10, 100)).toBeCloseTo(9.9);
    expect(applyLatency(10, -100, 0.5)).toBeCloseTo(10.05);
  });
  it('back-dates events using their timestamp', () => {
    expect(inputSongTime(10, 1000, 900, 1)).toBeCloseTo(9.9);
    expect(inputSongTime(10, 1000, 900, 0.5)).toBeCloseTo(9.95);
    expect(inputSongTime(10, 1000, undefined, 1)).toBe(10);
    expect(inputSongTime(10, 1000, 2000, 1)).toBe(10);
  });
});

describe('meters and milestones', () => {
  it('flags milestones', () => {
    expect([10, 25, 50, 100].every(isComboMilestone)).toBe(true);
    expect([0, 11, 75].some(isComboMilestone)).toBe(false);
  });
  it('counts down', () => {
    expect(countdownDigit(2.5)).toBe(3);
    expect(countdownDigit(1.2)).toBe(2);
    expect(countdownDigit(0.1)).toBe(1);
    expect(countdownDigit(-0.1)).toBe(0);
    expect(countdownDigit(-1)).toBeNull();
  });
});

describe('practice', () => {
  it('jumps back at loop end only when armed', () => {
    expect(loopJumpTarget({ a: 10, b: 20, on: true }, 20.01)).toBe(9);
    expect(loopJumpTarget({ a: 10, b: 20, on: true }, 15)).toBeNull();
    expect(loopJumpTarget({ a: 10, b: 20, on: false }, 25)).toBeNull();
    expect(loopJumpTarget({ a: 20, b: 10, on: true }, 25)).toBeNull();
    expect(loopJumpTarget({ a: 0.5, b: 3, on: true }, 3)).toBe(0);
  });
  it('steps speed 50..100% by 5', () => {
    expect(stepSpeed(1, 1)).toBe(1);
    expect(stepSpeed(1, -1)).toBe(0.95);
    expect(stepSpeed(0.5, -1)).toBe(0.5);
    expect(stepSpeed(0.55, -1)).toBe(0.5);
  });
});

describe('changeResult', () => {
  it('judges chord changes', () => {
    expect(changeResult(false, 'perfect')).toBeUndefined();
    expect(changeResult(true, 'good')).toBe('clean');
    expect(changeResult(true, 'miss')).toBe('missed');
    expect(changeResult(true, 'perfect', false)).toBe('wrong');
  });
});
