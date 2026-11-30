import { describe, expect, it } from 'vitest';
import { refineBoundaries, triadTemplate } from './refine';

/** HPCP frames (A-based bins) that are pure triads: `pattern` lists the chord per frame. */
function hpcpFor(pattern: string[]): Float32Array {
  const h = new Float32Array(pattern.length * 12);
  pattern.forEach((c, i) => h.set(triadTemplate(c)!, i * 12));
  return h;
}

describe('triadTemplate', () => {
  it('maps chords onto A-based HPCP bins', () => {
    // A-based: A=0, C=3, E=7, G=10
    expect([...triadTemplate('C')!].map((v, i) => (v ? i : -1)).filter((i) => i >= 0)).toEqual([3, 7, 10]);
    expect([...triadTemplate('Am')!].map((v, i) => (v ? i : -1)).filter((i) => i >= 0)).toEqual([0, 3, 7]);
    expect(triadTemplate('N')).toBeNull();
  });
});

describe('refineBoundaries', () => {
  it('moves a smeared boundary to the true chord change', () => {
    const hop = 0.1;
    const frames = [...Array(20).fill('C'), ...Array(20).fill('G')]; // true change at frame 20 -> 1.95 s
    const events = [
      { time: 0, duration: 2.3, chord: 'C' },
      { time: 2.3, duration: 1.7, chord: 'G' },
    ];
    const out = refineBoundaries(events, hpcpFor(frames), hop);
    expect(out[1].time).toBeCloseTo(1.95, 5);
    expect(out[0].duration).toBeCloseTo(1.95, 5);
    expect(out[1].time + out[1].duration).toBeCloseTo(4, 5);
  });

  it('leaves boundaries next to N untouched and respects the radius', () => {
    const frames = [...Array(10).fill('C'), ...Array(30).fill('G')];
    const events = [
      { time: 0, duration: 2.95, chord: 'C' },
      { time: 2.95, duration: 1.05, chord: 'G' },
    ];
    const out = refineBoundaries(events, hpcpFor(frames), 0.1, 0.5);
    expect(out[1].time).toBeCloseTo(2.45, 5); // true change is at 0.95 s but it may only move 0.5 s
    const withN = refineBoundaries(
      [{ time: 0, duration: 3, chord: 'N' }, { time: 3, duration: 1, chord: 'G' }],
      hpcpFor(frames),
      0.1,
    );
    expect(withN[1].time).toBe(3);
  });
});
