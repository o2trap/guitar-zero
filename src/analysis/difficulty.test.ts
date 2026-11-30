import { describe, expect, it } from 'vitest';
import type { BeatInfo, ChordEvent, Difficulty, LevelChart } from '../types';
import { DIFFICULTIES } from '../types';
import { beginnerMinSpacing, buildAllLevels, buildLevel, simplifyToTriad } from './difficulty';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });

function grid(bpm: number, duration: number, confidence = 0.8, offset = 0): BeatInfo {
  const beats: number[] = [];
  for (let t = offset; t < duration; t += 60 / bpm) beats.push(t);
  return { bpm, beats, confidence };
}

const songEnd = (chords: ChordEvent[]) => Math.max(0, ...chords.map((c) => c.time + c.duration));

function expectValidLevel(level: LevelChart, duration: number) {
  const { chords, strums } = level;
  for (let i = 0; i < chords.length; i++) {
    expect(chords[i].duration).toBeGreaterThan(0);
    expect(chords[i].chord).not.toBe('N');
    if (i > 0) expect(chords[i].time).toBeGreaterThanOrEqual(chords[i - 1].time + chords[i - 1].duration - 1e-9);
  }
  for (let i = 0; i < strums.length; i++) {
    const s = strums[i];
    expect(s.time).toBeGreaterThanOrEqual(0);
    expect(s.time).toBeLessThan(duration);
    if (i > 0) expect(s.time - strums[i - 1].time).toBeGreaterThanOrEqual(0.06 - 1e-9);
    // Active chord = last event starting at or before the strum (robust to float rounding of ends).
    const active = [...chords].reverse().find((c) => c.time <= s.time + 1e-9);
    if (active) expect(s.time).toBeLessThan(active.time + active.duration + 1e-9);
    expect(active, `strum at ${s.time} has an active chord`).toBeDefined();
    expect(s.chord).toBe(active!.chord);
  }
  // Every chord change has an isChange strum at its start.
  for (const c of chords) {
    if (c.time >= duration) continue;
    expect(strums.some((s) => s.isChange && Math.abs(s.time - c.time) < 1e-9)).toBe(true);
  }
}

/** A busy, messy chart at 120 bpm (beat = 0.5 s). */
function messyChords(): ChordEvent[] {
  return [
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
}

function randomChords(seed: number): ChordEvent[] {
  let a = seed * 9301 + 49297;
  const rand = () => (a = (a * 9301 + 49297) % 233280) / 233280;
  const labels = ['C', 'G', 'Am', 'F', 'Em', 'Dm', 'G7', 'N', 'A#', 'Cmaj7'];
  const chords: ChordEvent[] = [];
  let t = 0;
  for (let i = 0; i < 120; i++) {
    const d = 0.1 + rand() * (rand() < 0.3 ? 0.5 : 3);
    chords.push(ev(t, d, labels[Math.floor(rand() * labels.length)]));
    t += d;
  }
  return chords;
}

describe('buildLevel: chords', () => {
  it('pro keeps every change but drops N and fixes overlaps', () => {
    const chords = [ev(0, 1, 'N'), ev(1, 2.5, 'C'), ev(3, 1, 'G'), ev(4, 0, 'D'), ev(4, 1, 'G')];
    const lvl = buildLevel(chords, grid(120, 5), 5, 'pro');
    expect(lvl.difficulty).toBe('pro');
    expect(lvl.chords).toEqual([ev(1, 2, 'C'), ev(3, 2, 'G')]);
    expectValidLevel(lvl, 5);
  });

  it('advanced drops changes shorter than ~1 beat and fills short silences', () => {
    const lvl = buildLevel(messyChords(), grid(120, 18), 18, 'advanced');
    expectValidLevel(lvl, 18);
    expect(lvl.chords.map((e) => e.chord)).not.toContain('Em');
    const g = lvl.chords.find((e) => e.chord === 'G')!;
    const am = lvl.chords.find((e) => e.chord === 'Am')!;
    expect(g.time + g.duration).toBeCloseTo(am.time);
    for (const e of lvl.chords) expect(e.duration).toBeGreaterThanOrEqual(0.45);
  });

  it('beginner simplifies to triads, removes rare chords and spaces changes ~2 bars apart', () => {
    const lvl = buildLevel(messyChords(), grid(120, 18), 18, 'beginner');
    expectValidLevel(lvl, 18);
    for (const e of lvl.chords) expect(e.chord).toMatch(/^[A-G]#?m?$/);
    expect(lvl.chords.map((e) => e.chord)).not.toContain('D#m');
    for (const e of lvl.chords) expect(e.duration).toBeGreaterThanOrEqual(beginnerMinSpacing(0.5) * 0.95 - 1e-9);
    expect(beginnerMinSpacing(0.5)).toBeCloseTo(4); // 2 bars at 120 bpm
    expect(beginnerMinSpacing(1)).toBeCloseTo(4); // 1 bar at 60 bpm (capped)
    expect(beginnerMinSpacing(60 / 180)).toBeCloseTo(8 / 3); // 2 bars at 180 bpm
  });

  it('handles empty, all-N and missing-tempo input', () => {
    expect(buildLevel([], grid(120, 10), 10, 'beginner')).toEqual({ difficulty: 'beginner', chords: [], strums: [] });
    expect(buildLevel([ev(0, 10, 'N')], grid(120, 10), 10, 'pro').strums).toEqual([]);
    const noTempo: BeatInfo = { bpm: 0, beats: [], confidence: 0 };
    const lvl = buildLevel([ev(0, 2, 'C'), ev(2, 0.2, 'G'), ev(2.2, 2, 'D')], noTempo, 4.2, 'advanced');
    expectValidLevel(lvl, 4.2);
    expect(lvl.chords.map((e) => e.chord)).toEqual(['C', 'D']);
  });
});

describe('buildLevel: strums', () => {
  it('beginner: one strum per change, plus one per bar inside chords longer than 2 bars', () => {
    const chords = [ev(0, 4, 'C'), ev(4, 4, 'G'), ev(8, 8, 'Am')]; // 120 bpm: bar = 2 s
    const lvl = buildLevel(chords, grid(120, 16), 16, 'beginner');
    expectValidLevel(lvl, 16);
    expect(lvl.strums.map((s) => [s.time, s.chord, s.isChange])).toEqual([
      [0, 'C', true],
      [4, 'G', true],
      [8, 'Am', true],
      [10, 'Am', false],
      [12, 'Am', false],
      [14, 'Am', false],
    ]);
  });

  it('advanced: beats 1 and 3, a change strum even when the change is off the grid', () => {
    const chords = [ev(0, 4.25, 'C'), ev(4.25, 3.75, 'G')]; // G starts on the "and" of beat 1
    const lvl = buildLevel(chords, grid(120, 8), 8, 'advanced');
    expectValidLevel(lvl, 8);
    const times = lvl.strums.map((s) => s.time);
    expect(times).toEqual([0, 1, 2, 3, 4.25, 5, 6, 7]);
    expect(lvl.strums.filter((s) => s.isChange).map((s) => s.time)).toEqual([0, 4.25]);
  });

  it('pro: quarter notes at 140 bpm, 8th notes at 80 bpm', () => {
    const fast = buildLevel([ev(0, 6, 'C'), ev(6, 6, 'G')], grid(140, 12), 12, 'pro');
    expectValidLevel(fast, 12);
    const fastGaps = fast.strums.slice(1).map((s, i) => s.time - fast.strums[i].time);
    for (const g of fastGaps) expect(g).toBeGreaterThan(60 / 140 - 0.1);
    expect(fast.strums.length).toBeGreaterThanOrEqual(Math.floor((12 * 140) / 60) - 2);

    const slow = buildLevel([ev(0, 6, 'C'), ev(6, 6, 'G')], grid(80, 12), 12, 'pro');
    expectValidLevel(slow, 12);
    const eighth = 60 / 80 / 2;
    const slowGaps = slow.strums.slice(1).map((s, i) => s.time - slow.strums[i].time);
    expect(Math.min(...slowGaps)).toBeCloseTo(eighth, 2);
    expect(slow.strums.length).toBeGreaterThanOrEqual(Math.floor(12 / eighth) - 3);
  });

  it('falls back to a bpm grid when beat confidence is low, and to chord-anchored beats without tempo', () => {
    const chords = [ev(1, 4, 'C'), ev(5, 4, 'G')];
    const lowConf: BeatInfo = { bpm: 120, beats: [0.3, 2.9], confidence: 0.05 };
    const a = buildLevel(chords, lowConf, 9, 'pro');
    expectValidLevel(a, 9);
    expect(a.strums.length).toBeGreaterThan(10);

    const none: BeatInfo = { bpm: 0, beats: [], confidence: 0 };
    const b = buildLevel(chords, none, 9, 'advanced');
    expectValidLevel(b, 9);
    // 120 bpm grid anchored at each chord start: half notes every 1 s.
    expect(b.strums.map((s) => s.time)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('drops strums at or past the song end', () => {
    const lvl = buildLevel([ev(0, 20, 'C')], grid(120, 20), 10, 'pro');
    expectValidLevel(lvl, 10);
    expect(Math.max(...lvl.strums.map((s) => s.time))).toBeLessThan(10);
  });
});

describe('buildAllLevels', () => {
  it('beginner <= advanced <= pro in chords and strums, on many charts', () => {
    const cases: Array<[ChordEvent[], BeatInfo]> = [
      [messyChords(), grid(120, 18)],
      ...[1, 2, 3, 4, 5, 6].map((s): [ChordEvent[], BeatInfo] => {
        const c = randomChords(s);
        const bpms = [70, 95, 120, 140, 170, 200];
        return [c, grid(bpms[s - 1], songEnd(c), s % 3 === 0 ? 0.05 : 0.7, 0.13)];
      }),
      [randomChords(9), { bpm: 0, beats: [], confidence: 0 }],
    ];
    for (const [chords, beat] of cases) {
      const duration = Math.max(songEnd(chords), 1);
      const levels = buildAllLevels(chords, beat, duration);
      for (const d of DIFFICULTIES as Difficulty[]) {
        expect(levels[d].difficulty).toBe(d);
        expectValidLevel(levels[d], duration);
      }
      expect(levels.beginner.chords.length).toBeLessThanOrEqual(levels.advanced.chords.length);
      expect(levels.advanced.chords.length).toBeLessThanOrEqual(levels.pro.chords.length);
      expect(levels.beginner.strums.length).toBeLessThanOrEqual(levels.advanced.strums.length);
      expect(levels.advanced.strums.length).toBeLessThanOrEqual(levels.pro.strums.length);
    }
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

describe('seventh chords across levels', () => {
  it('beginner simplifies 7 / maj7 / m7 to triads; advanced and pro keep them (shapes exist for all)', () => {
    const chords = [ev(0, 4, 'Dm7'), ev(4, 4, 'G7'), ev(8, 4, 'Cmaj7'), ev(12, 4, 'A7')];
    const levels = buildAllLevels(chords, grid(120, 16), 16);
    expect(levels.pro.chords.map((c) => c.chord)).toEqual(['Dm7', 'G7', 'Cmaj7', 'A7']);
    expect(levels.advanced.chords.map((c) => c.chord)).toEqual(['Dm7', 'G7', 'Cmaj7', 'A7']);
    expect(levels.beginner.chords.map((c) => c.chord)).toEqual(['Dm', 'G', 'C', 'A']);
    for (const s of levels.beginner.strums) expect(['Dm', 'G', 'C', 'A']).toContain(s.chord);
  });
});
