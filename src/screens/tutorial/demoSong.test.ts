import { describe, expect, it } from 'vitest';
import { DIFFICULTIES } from '../../types';
import { DEMO_BEAT, DEMO_PROGRESSION, demoArrangement, demoChart, demoSongRecord, isDemoSong, parseTriad } from './demoSong';

describe('tutorial demo song', () => {
  const chart = demoChart();

  it('is ~45 s of G–C–D–Em at 90 bpm, twice through', () => {
    expect(chart.duration).toBeGreaterThan(40);
    expect(chart.duration).toBeLessThan(50);
    expect(chart.beat.bpm).toBe(90);
    expect(chart.chords.map((c) => c.chord)).toEqual([...DEMO_PROGRESSION, ...DEMO_PROGRESSION]);
    for (let i = 1; i < chart.beat.beats.length; i++) expect(chart.beat.beats[i] - chart.beat.beats[i - 1]).toBeCloseTo(DEMO_BEAT, 5);
  });

  it('has all three valid levels: sorted strums inside the song, on the beat, chords from the progression', () => {
    for (const d of DIFFICULTIES) {
      const lv = chart.levels[d];
      expect(lv.difficulty).toBe(d);
      expect(lv.strums.length).toBeGreaterThan(0);
      lv.strums.forEach((s, i) => {
        expect(s.time).toBeGreaterThanOrEqual(0);
        expect(s.time).toBeLessThan(chart.duration);
        if (i > 0) expect(s.time).toBeGreaterThan(lv.strums[i - 1].time);
        expect(DEMO_PROGRESSION).toContain(s.chord);
        // On the 8th-note grid (Pro adds 8ths below 100 bpm).
        const eighths = s.time / (DEMO_BEAT / 2);
        expect(Math.abs(eighths - Math.round(eighths))).toBeLessThan(1e-3);
      });
      for (const c of lv.chords) expect(DEMO_PROGRESSION).toContain(c.chord);
    }
  });

  it('Beginner = one strum per chord change (8 changes); harder levels add strums', () => {
    const b = chart.levels.beginner;
    expect(b.strums).toHaveLength(8);
    expect(b.strums.every((s) => s.isChange)).toBe(true);
    expect(b.strums.map((s) => s.time)).toEqual(chart.chords.map((c) => c.time));
    expect(chart.levels.advanced.strums.length).toBeGreaterThan(b.strums.length);
    expect(chart.levels.pro.strums.length).toBeGreaterThan(chart.levels.advanced.strums.length);
  });

  it('is a library-free song record', () => {
    const rec = demoSongRecord();
    expect(isDemoSong(rec)).toBe(true);
    expect(rec.audio).toBeUndefined();
    expect(rec.best).toEqual({});
  });

  it('arranges drums, bass, pad and a guide guitar accented on the Beginner targets', () => {
    const a = demoArrangement(chart);
    expect(a.drums.some((d) => d.kind === 'kick')).toBe(true);
    expect(a.drums.filter((d) => d.kind === 'snare').every((d) => d.time >= 4 * DEMO_BEAT - 1e-6)).toBe(true);
    expect(a.pad).toHaveLength(chart.chords.length);
    expect(a.bass.every((n) => n.freq > 60 && n.freq < 160)).toBe(true);
    const accents = a.guitar.filter((g) => g.velocity > 0.5).map((g) => g.time);
    expect(accents).toEqual(chart.levels.beginner.strums.map((s) => s.time));
    expect(a.guitar.every((g) => g.time < chart.duration)).toBe(true);
  });

  it('parses triads', () => {
    expect(parseTriad('Em')).toEqual({ root: 4, minor: true });
    expect(parseTriad('F#')).toEqual({ root: 6, minor: false });
    expect(parseTriad('N')).toBeNull();
  });
});
