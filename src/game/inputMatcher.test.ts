import { describe, expect, it } from 'vitest';
import { InputMatcher, playableCount } from './inputMatcher';
import { windowsFor } from './scoring';
import type { ChordEvent } from '../types';

const W = windowsFor('medium'); // perfect 0.09, good 0.18
const ev = (time: number, chord = 'C', duration = 1): ChordEvent => ({ time, duration, chord });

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

  it('reports original indices for unsorted input and skips "N"', () => {
    const events = [ev(3, 'G'), ev(1, 'C'), ev(2, 'N'), ev(2, 'Am')];
    const m = new InputMatcher(events, W);
    expect(m.total).toBe(3);
    expect(playableCount(events)).toBe(3);
    expect(m.hit(1)?.index).toBe(1);
    expect(m.hit(2)?.index).toBe(3);
    expect(m.hit(3)?.event.chord).toBe('G');
  });

  it('chordOk=false → Miss by default, consuming the event', () => {
    const m = new InputMatcher([ev(1)], W);
    expect(m.hit(1.0, false)).toMatchObject({ index: 0, judgement: 'miss' });
    expect(m.hit(1.01)).toBeNull();
  });

  it("chordOk=false with wrongChord 'downgrade'", () => {
    const m = new InputMatcher([ev(1), ev(2)], W, { wrongChord: 'downgrade' });
    expect(m.hit(1.0, false)?.judgement).toBe('good');
    expect(m.hit(2.15, false)?.judgement).toBe('miss');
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
