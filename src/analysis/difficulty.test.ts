import { describe, expect, it } from 'vitest';
import type { Chart, ChordEvent, Difficulty } from '../types';
import { chartForDifficulty, easyMinBeats, simplifyToTriad } from './difficulty';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });

function chart(chords: ChordEvent[], bpm = 120, duration?: number): Chart {
  const end = duration ?? Math.max(0, ...chords.map((c) => c.time + c.duration));
  const beats: number[] = [];
  for (let t = 0; t < end; t += 60 / bpm) beats.push(t);
  return { chords, beat: { bpm, beats, confidence: 0.8 }, duration: end, version: 1 };
}

function expectValid(events: ChordEvent[]) {
  for (let i = 0; i < events.length; i++) {
    expect(events[i].duration).toBeGreaterThan(0);
    expect(events[i].chord).not.toBe('N');
    if (i > 0) expect(events[i].time).toBeGreaterThanOrEqual(events[i - 1].time + events[i - 1].duration - 1e-9);
  }
}

/** A busy, messy chart at 120 bpm (beat = 0.5 s). */
function messyChart(): Chart {
  const chords: ChordEvent[] = [
    ev(0, 1.5, 'N'),
    ev(1.5, 2, 'C'),
    ev(3.5, 0.3, 'Em'), // < 1 beat
    ev(3.8, 1.7, 'G'),
    ev(5.5, 0.1, 'N'), // short silence
    ev(5.6, 2, 'Am'),
    ev(7.6, 0.6, 'Am7'),
    ev(8.2, 0.75, 'F'),
    ev(8.95, 2.05, 'C'),
    ev(11, 0.5, 'D#dim'), // rare
    ev(11.5, 2.5, 'G'),
    ev(14, 1, 'Fmaj7'),
    ev(15, 3, 'C'),
  ];
  return chart(chords, 120, 18);
}

describe('chartForDifficulty', () => {
  it('hard keeps every change but drops N and fixes overlaps', () => {
    const c = chart([ev(0, 1, 'N'), ev(1, 2.5, 'C'), ev(3, 1, 'G'), ev(4, 0, 'D'), ev(4, 1, 'G')]);
    const out = chartForDifficulty(c, 'hard');
    expect(out).toEqual([ev(1, 2, 'C'), ev(3, 2, 'G')]);
    expectValid(out);
  });

  it('medium drops changes shorter than ~1 beat', () => {
    const out = chartForDifficulty(messyChart(), 'medium');
    expectValid(out);
    expect(out.map((e) => e.chord)).not.toContain('Em');
    // the 0.1 s silence between G and Am is filled
    const g = out.find((e) => e.chord === 'G')!;
    const am = out.find((e) => e.chord === 'Am')!;
    expect(g.time + g.duration).toBeCloseTo(am.time);
    for (const e of out) expect(e.duration).toBeGreaterThanOrEqual(0.45);
  });

  it('easy simplifies to triads, removes rare chords and spaces changes', () => {
    const c = messyChart();
    const out = chartForDifficulty(c, 'easy');
    expectValid(out);
    for (const e of out) expect(e.chord).toMatch(/^[A-G]#?m?$/);
    expect(out.map((e) => e.chord)).not.toContain('D#m');
    const minGap = easyMinBeats(120) * 0.5 * 0.95;
    for (const e of out) expect(e.duration).toBeGreaterThanOrEqual(minGap);
  });

  it('easy <= medium <= hard in number of changes', () => {
    const levels: Difficulty[] = ['easy', 'medium', 'hard'];
    const charts = [messyChart(), randomChart(1), randomChart(2), randomChart(3), randomChart(4, 170)];
    for (const c of charts) {
      const [e, m, h] = levels.map((d) => chartForDifficulty(c, d));
      [e, m, h].forEach(expectValid);
      expect(e.length).toBeLessThanOrEqual(m.length);
      expect(m.length).toBeLessThanOrEqual(h.length);
    }
  });

  it('handles empty, all-N and missing-tempo charts', () => {
    expect(chartForDifficulty(chart([]), 'easy')).toEqual([]);
    expect(chartForDifficulty(chart([ev(0, 10, 'N')]), 'hard')).toEqual([]);
    const noTempo: Chart = { ...chart([ev(0, 2, 'C'), ev(2, 0.2, 'G'), ev(2.2, 2, 'D')]), beat: { bpm: 0, beats: [], confidence: 0 } };
    const out = chartForDifficulty(noTempo, 'medium');
    expectValid(out);
    expect(out.map((e) => e.chord)).toEqual(['C', 'D']);
  });

  it('easy spacing grows with tempo', () => {
    expect(easyMinBeats(80)).toBe(2);
    expect(easyMinBeats(120)).toBe(4);
    expect(easyMinBeats(170)).toBe(8);
    expect(easyMinBeats(0)).toBe(2);
  });
});

describe('simplifyToTriad', () => {
  it.each([
    ['C', 'C'],
    ['Am', 'Am'],
    ['Am7', 'Am'],
    ['Cmaj7', 'C'],
    ['Cmin', 'Cm'],
    ['Bdim', 'Bm'],
    ['Dsus4', 'D'],
    ['G7', 'G'],
    ['F#m7b5', 'F#m'],
    ['Bb', 'A#'],
    ['Ebm', 'D#m'],
    ['C/G', 'C'],
    ['Caug', 'C'],
    ['N', 'N'],
  ])('%s -> %s', (input, expected) => {
    expect(simplifyToTriad(input)).toBe(expected);
  });
});

function randomChart(seed: number, bpm = 120): Chart {
  let a = seed * 9301 + 49297;
  const rand = () => ((a = (a * 9301 + 49297) % 233280) / 233280);
  const labels = ['C', 'G', 'Am', 'F', 'Em', 'Dm', 'G7', 'N', 'A#', 'Cmaj7'];
  const chords: ChordEvent[] = [];
  let t = 0;
  for (let i = 0; i < 120; i++) {
    const d = 0.1 + rand() * (rand() < 0.3 ? 0.5 : 3);
    chords.push(ev(t, d, labels[Math.floor(rand() * labels.length)]));
    t += d;
  }
  return chart(chords, bpm, t);
}
