import { describe, expect, it } from 'vitest';
import type { ChordEvent } from '../types';
import { absorbShort, framesToEvents, mergeIdentical, normalizeEvents, snapToBeats } from './segments';

const ev = (time: number, duration: number, chord: string, strength?: number): ChordEvent =>
  strength === undefined ? { time, duration, chord } : { time, duration, chord, strength };

function expectClean(events: ChordEvent[]) {
  for (let i = 0; i < events.length; i++) {
    expect(events[i].duration).toBeGreaterThan(0);
    if (i > 0) expect(events[i].time).toBeGreaterThanOrEqual(events[i - 1].time + events[i - 1].duration - 1e-9);
  }
}

describe('framesToEvents', () => {
  it('merges runs and places boundaries halfway between frames', () => {
    const labels = ['C', 'C', 'C', 'C', 'G', 'G', 'G', 'G'];
    const out = framesToEvents(labels, null, 0.5, { minDuration: 0, duration: 4 });
    expect(out).toEqual([ev(0, 1.75, 'C'), ev(1.75, 2.25, 'G')]);
  });

  it('averages strengths per run', () => {
    const out = framesToEvents(['C', 'C', 'G'], [0.2, 0.4, 0.9], 1, { minDuration: 0, duration: 3 });
    expect(out[0].strength).toBeCloseTo(0.3);
    expect(out[1].strength).toBeCloseTo(0.9);
  });

  it('absorbs short blips into neighbours', () => {
    // 0.1 s hop: 2 s C, 0.2 s Em blip, 2 s C, 0.2 s D blip, 2 s G
    const labels = [
      ...Array(20).fill('C'), 'Em', 'Em', ...Array(20).fill('C'), 'D', 'D', ...Array(20).fill('G'),
    ];
    const out = framesToEvents(labels, null, 0.1, { minDuration: 0.35, duration: 6.4 });
    expect(out.map((e) => e.chord)).toEqual(['C', 'G']);
    expectClean(out);
    expect(out[0].time).toBe(0);
    expect(out[1].time + out[1].duration).toBeCloseTo(6.4);
  });

  it('snaps boundaries to beats within tolerance', () => {
    const labels = [...Array(19).fill('C'), ...Array(21).fill('G')]; // boundary at 1.85
    const beats = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
    const out = framesToEvents(labels, null, 0.1, { duration: 4, beats, snapTolerance: 0.2 });
    expect(out[1].time).toBeCloseTo(2);
    const far = framesToEvents(labels, null, 0.1, { duration: 4, beats, snapTolerance: 0.1 });
    expect(far[1].time).toBeCloseTo(1.85);
  });

  it('applies a refine hook before snapping', () => {
    const labels = [...Array(10).fill('C'), ...Array(10).fill('G')];
    const out = framesToEvents(labels, null, 0.1, {
      duration: 2,
      refine: (evs) => [{ ...evs[0], duration: 1.2 }, { ...evs[1], time: 1.2, duration: 0.8 }],
    });
    expect(out[1].time).toBeCloseTo(1.2);
  });

  it('returns [] for no frames', () => {
    expect(framesToEvents([], null, 0.1)).toEqual([]);
  });
});

describe('event list helpers', () => {
  it('normalizeEvents sorts, trims overlaps and drops zero-length events', () => {
    const out = normalizeEvents([ev(2, 2, 'G'), ev(0, 3, 'C'), ev(5, 0, 'D'), ev(4, 1, 'Am')], 4.5);
    expect(out).toEqual([ev(0, 2, 'C'), ev(2, 2, 'G'), ev(4, 0.5, 'Am')]);
    expectClean(out);
  });

  it('mergeIdentical merges touching same-label events with weighted strength', () => {
    const out = mergeIdentical([ev(0, 1, 'C', 1), ev(1, 3, 'C', 0), ev(4, 1, 'G')]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ time: 0, duration: 4, chord: 'C' });
    expect(out[0].strength).toBeCloseTo(0.25);
  });

  it('absorbShort fuses neighbours that share a label', () => {
    const out = absorbShort([ev(0, 2, 'C'), ev(2, 0.2, 'F'), ev(2.2, 2, 'C')], 0.5);
    expect(out).toEqual([ev(0, 4.2, 'C')]);
  });

  it('absorbShort prefers the longer neighbour, and a chord over "N"', () => {
    expect(absorbShort([ev(0, 1, 'C'), ev(1, 0.2, 'F'), ev(1.2, 3, 'G')], 0.5)).toEqual([
      ev(0, 1, 'C'),
      ev(1, 3.2, 'G'),
    ]);
    const out = absorbShort([ev(0, 5, 'N'), ev(5, 0.2, 'F'), ev(5.2, 1, 'G')], 0.5);
    expect(out.map((e) => e.chord)).toEqual(['N', 'G']);
    expect(out[1].time).toBe(5);
    expect(out[1].duration).toBeCloseTo(1.2);
  });

  it('absorbShort drops isolated short events and never overlaps', () => {
    const out = absorbShort([ev(0, 2, 'C'), ev(3, 0.1, 'D'), ev(4, 2, 'G')], 0.5);
    expect(out.map((e) => e.chord)).toEqual(['C', 'G']);
    expectClean(out);
  });

  it('snapToBeats leaves non-touching or too-far boundaries alone', () => {
    const out = snapToBeats([ev(0, 1.9, 'C'), ev(1.9, 2, 'G'), ev(5, 1, 'D')], [0, 1, 2, 3, 4, 5.4], 0.15);
    expect(out[1].time).toBe(2);
    expect(out[0].duration).toBe(2);
    expect(out[2].time).toBe(5);
  });
});
