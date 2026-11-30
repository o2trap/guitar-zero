import { describe, expect, it } from 'vitest';
import { InputMatcher } from './inputMatcher';
import { windowsFor } from './scoring';
import type { StrumNote } from '../types';

const W = windowsFor('advanced'); // perfect 0.09, good 0.18
const ev = (time: number, chord = 'C', isChange = false): StrumNote => ({ time, chord, isChange });

describe('InputMatcher', () => {
  it('judges early and late hits by timing', () => {
    const m = new InputMatcher([ev(1), ev(2), ev(3), ev(4)], W);
    expect(m.hit(1.0)).toMatchObject({ index: 0, judgement: 'perfect' });
    expect(m.hit(1.92)).toMatchObject({ index: 1, judgement: 'perfect' });
    const late = m.hit(3.15);
    expect(late).toMatchObject({ index: 2, judgement: 'good' });
    expect(late!.delta).toBeCloseTo(0.15);
    const early = m.hit(3.85);
    expect(early).toMatchObject({ index: 3, judgement: 'good' });
    expect(early!.delta).toBeCloseTo(-0.15);
    expect(m.isDone).toBe(true);
  });

  it('returns null for hits outside every Good window (ghost hits)', () => {
    const m = new InputMatcher([ev(1), ev(2)], W);
    expect(m.hit(1.5)).toBeNull();
    expect(m.hit(0.5)).toBeNull();
    expect(m.judgedCount).toBe(0);
  });

  it('an event can only be hit once (double hit)', () => {
    const m = new InputMatcher([ev(1), ev(3)], W);
    expect(m.hit(1.0)?.index).toBe(0);
    expect(m.hit(1.05)).toBeNull();
    expect(m.judgedCount).toBe(1);
  });

  it('a second hit goes to the next event if it is in range', () => {
    const m = new InputMatcher([ev(1), ev(1.25)], W);
    expect(m.hit(1.1)?.index).toBe(0); // nearest is 1.0 (0.1) vs 1.25 (0.15)
    expect(m.hit(1.12)).toMatchObject({ index: 1, judgement: 'good' });
  });

  it('picks the nearest un-hit event', () => {
    const m = new InputMatcher([ev(1), ev(1.3)], W);
    expect(m.hit(1.2)?.index).toBe(1);
    // event 0 is then missed on tick once its window passes
    expect(m.tick(1.25).map((r) => r.index)).toEqual([0]);
  });

  it('tick reports each passed event exactly once', () => {
    const m = new InputMatcher([ev(1), ev(2), ev(3)], W);
    expect(m.tick(1.18)).toEqual([]); // boundary still hittable
    expect(m.hit(1.18)?.judgement).toBe('good');
    expect(m.tick(2.19).map((r) => r.index)).toEqual([1]);
    expect(m.tick(2.5)).toEqual([]);
    const missed = m.tick(10);
    expect(missed.map((r) => r.index)).toEqual([2]);
    expect(missed[0].judgement).toBe('miss');
    expect(m.isDone).toBe(true);
    expect(m.hit(3.0)).toBeNull();
  });

  it('reports original indices for unsorted input; total = strums.length', () => {
    const strums = [ev(3, 'G', true), ev(1, 'C', true), ev(2, 'C'), ev(2.5, 'Am', true)];
    const m = new InputMatcher(strums, W);
    expect(m.total).toBe(4);
    expect(m.hit(1)?.index).toBe(1);
    expect(m.hit(2)?.index).toBe(2);
    expect(m.hit(2.5)?.index).toBe(3);
    expect(m.hit(3)?.note).toMatchObject({ chord: 'G', isChange: true });
  });

  it('handles dense pro 8th-note strums (~6 per second)', () => {
    const pro = windowsFor('pro');
    const strums = Array.from({ length: 12 }, (_, i) => ev(1 + i / 6));
    const m = new InputMatcher(strums, pro);
    const hits = strums.map((s, i) => m.hit(s.time + (i % 2 ? 0.03 : -0.06)));
    expect(hits.map((h) => h?.index)).toEqual(strums.map((_, i) => i));
    expect(hits.map((h) => h?.judgement)).toEqual(strums.map((_, i) => (i % 2 ? 'perfect' : 'good')));
  });

  it('works with any {time} targets', () => {
    const m = new InputMatcher([{ time: 1 }, { time: 2 }], W);
    expect(m.hit(2.01)).toMatchObject({ index: 1, isChange: false, change: null });
  });

  describe('two tracks: strum timing + chord changes', () => {
    it('non-change strums have no change judgement', () => {
      const m = new InputMatcher([ev(1)], W);
      expect(m.hit(1)).toMatchObject({ judgement: 'perfect', isChange: false, change: null, chordChecked: false });
    });

    it('chordOk undefined (tap mode): change judged on timing only, chordChecked false', () => {
      const m = new InputMatcher([ev(1, 'C', true), ev(2, 'G', true)], W);
      expect(m.changeTotal).toBe(2);
      expect(m.hit(1.12)).toMatchObject({ judgement: 'good', timing: 'good', change: 'clean', chordChecked: false });
      expect(m.tick(5)[0]).toMatchObject({ index: 1, judgement: 'miss', change: 'missed' });
    });

    it('chordOk true: clean change, chordChecked true', () => {
      const m = new InputMatcher([ev(1, 'C', true)], W);
      expect(m.hit(1.0, true)).toMatchObject({ judgement: 'perfect', change: 'clean', chordChecked: true, chordOk: true });
    });

    it('chordOk false: strum capped at Good, change Missed, target consumed', () => {
      const m = new InputMatcher([ev(1, 'C', true), ev(2, 'C', false), ev(3, 'G', true)], W);
      expect(m.hit(1.0, false)).toMatchObject({ judgement: 'good', timing: 'perfect', change: 'missed', chordChecked: true });
      expect(m.hit(1.01)).toBeNull();
      expect(m.hit(2.15, false)).toMatchObject({ judgement: 'good', change: null });
      expect(m.hit(3.0, true)).toMatchObject({ change: 'clean' });
    });
  });

  it('reset allows replaying', () => {
    const m = new InputMatcher([ev(1)], W);
    m.hit(1);
    expect(m.isJudged(0)).toBe(true);
    m.reset();
    expect(m.isJudged(0)).toBe(false);
    expect(m.hit(1)?.judgement).toBe('perfect');
  });
});
