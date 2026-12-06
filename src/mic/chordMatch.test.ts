import { describe, expect, it } from 'vitest';
import { ALL_CHORD_LABELS } from '../game/chordShapes';
import { DIFFICULTIES } from '../types';
import { buildStrum } from './analyzer';
import { analyzeChroma } from './chroma';
import { CHORD_TEMPLATES, chordMatchOptionsFor, matchChord } from './chordMatch';
import { addNoise, addReverb, synthStrum, type StrumSynthOptions } from './guitarSynth';

const sr = 48000;

/** Chroma of the pipeline's window (onset + 30 ms … + 200 ms) of one synthesised strum. */
function strumChroma(chord: string, seed: number, opts: StrumSynthOptions & { reverb?: boolean; noise?: number } = {}) {
  let s = synthStrum(chord, sr, { duration: 1, seed, ...opts })!;
  if (opts.reverb) s = addReverb(s, sr, { mix: 0.3, rt60: 1.2 });
  if (opts.noise) addNoise(s, opts.noise, seed + 1);
  return analyzeChroma(s.subarray(Math.round(0.03 * sr), Math.round(0.2 * sr)), sr);
}

const CONDITIONS: Record<string, StrumSynthOptions & { reverb?: boolean; noise?: number }> = {
  'dry down': {},
  'reverb + noise': { reverb: true, noise: 0.003 },
  'up strum, top 4 strings, reverb': { direction: 'up', strings: 4, reverb: true, noise: 0.001 },
  'soft, dark, slow spread': { velocity: 0.08, brightness: 0.3, spreadMs: 40, noise: 0.0005 },
};

describe('chord templates', () => {
  it('has 24 unique triads with the analysis labels', () => {
    expect(CHORD_TEMPLATES.map((t) => t.label).sort()).toEqual([...ALL_CHORD_LABELS].sort());
  });
});

describe('matchChord on synthesised strums of all 24 shapes', () => {
  for (const [name, cond] of Object.entries(CONDITIONS)) {
    it(`identifies ≥ 22/24 (${name}) and accepts the expected chord`, () => {
      let correct = 0;
      const okBy: Record<string, number> = { beginner: 0, advanced: 0, pro: 0 };
      const misses: string[] = [];
      ALL_CHORD_LABELS.forEach((c, i) => {
        const a = strumChroma(c, 100 + i * 13, cond);
        const m = matchChord(a.chroma, c);
        if (m.best === c) correct++;
        else misses.push(`${c}→${m.best}`);
        for (const d of DIFFICULTIES) if (matchChord(a.chroma, c, chordMatchOptionsFor(d)).chordOk) okBy[d]++;
      });
      console.log(`[chords] ${name}: best ${correct}/24, chordOk beginner ${okBy.beginner}/24 advanced ${okBy.advanced}/24 pro ${okBy.pro}/24${misses.length ? ' misses ' + misses.join(' ') : ''}`);
      expect(correct).toBeGreaterThanOrEqual(22);
      expect(okBy.beginner).toBeGreaterThanOrEqual(23);
      expect(okBy.advanced).toBeGreaterThanOrEqual(22);
      expect(okBy.pro).toBeGreaterThanOrEqual(22);
    });
  }

  it('rejects wrong chords: expected C, played Am / F / G / Em / Cm (all difficulties)', () => {
    for (const [played, seed] of [['Am', 1], ['F', 2], ['G', 3], ['Em', 4], ['Cm', 5]] as const) {
      const a = strumChroma(played, seed, { reverb: true, noise: 0.002 });
      for (const d of DIFFICULTIES) {
        const m = matchChord(a.chroma, 'C', chordMatchOptionsFor(d));
        expect(m.chordOk, `${played} vs C @${d}`).toBe(false);
        expect(m.best).toBe(played);
        expect(m.expectedScore!).toBeLessThan(m.bestScore);
      }
    }
  });

  it('cross-matrix false accepts are rare (none on pro)', () => {
    const fa: Record<string, number> = { beginner: 0, advanced: 0, pro: 0 };
    ALL_CHORD_LABELS.forEach((played, i) => {
      const a = strumChroma(played, 500 + i, { reverb: true, noise: 0.002 });
      for (const d of DIFFICULTIES) {
        const o = chordMatchOptionsFor(d);
        for (const exp of ALL_CHORD_LABELS) if (exp !== played && matchChord(a.chroma, exp, o).chordOk) fa[d]++;
      }
    });
    console.log(`[chords] false accepts over 24×23 wrong pairs: beginner ${fa.beginner}, advanced ${fa.advanced}, pro ${fa.pro}`);
    expect(fa.pro).toBe(0);
    expect(fa.advanced).toBeLessThanOrEqual(2);
    expect(fa.beginner).toBeLessThanOrEqual(6);
  });

  it('understands flats / extensions in the expected label', () => {
    const a = strumChroma('A#', 9);
    expect(matchChord(a.chroma, 'Bb').chordOk).toBe(true);
    const b = strumChroma('Am', 10);
    expect(matchChord(b.chroma, 'Am7').chordOk).toBe(true);
    expect(matchChord(b.chroma, 'N').chordOk).toBeUndefined();
    expect(matchChord(b.chroma, null).chordOk).toBeUndefined();
    expect(matchChord(b.chroma).best).toBe('Am');
  });
});

describe('no chord', () => {
  it('silence / empty chroma → "N"; chordOk follows the difficulty', () => {
    const z = new Float32Array(12);
    expect(matchChord(z).best).toBe('N');
    expect(matchChord(z).confidence).toBe(0);
    expect(matchChord(z, 'C', chordMatchOptionsFor('pro')).chordOk).toBe(false);
    expect(matchChord(z, 'C', chordMatchOptionsFor('advanced')).chordOk).toBe(false);
    expect(matchChord(z, 'C', chordMatchOptionsFor('beginner')).chordOk).toBeUndefined();
    expect(matchChord(z).chordOk).toBeUndefined();
  });

  it('flat chroma (all classes equal) → "N"', () => {
    expect(matchChord(new Float32Array(12).fill(1), 'C').best).toBe('N');
  });

  it('noise burst through buildStrum → "N"', () => {
    const n = addNoise(new Float32Array(8160), 0.05, 11);
    const a = analyzeChroma(n, sr);
    const f = { ctxTime: 1, onsetStrength: 3, strength: 0.5, chroma: a.chroma, tonalness: a.tonalness, rms: a.rms, windowMs: 170 };
    const s = buildStrum(f, 'G', chordMatchOptionsFor('pro'));
    expect(s.chord).toBe('N');
    expect(s.chordOk).toBe(false);
    expect(buildStrum(f, null).chordOk).toBeUndefined();
    expect(buildStrum(f, 'G', chordMatchOptionsFor('beginner')).chordOk).toBeUndefined();
  });

  it('presets get stricter from beginner to pro', () => {
    const [b, a, p] = DIFFICULTIES.map(chordMatchOptionsFor);
    expect(b.margin).toBeGreaterThan(a.margin);
    expect(a.margin).toBeGreaterThan(p.margin);
    expect(b.minExpectedScore).toBeLessThan(p.minExpectedScore);
    chordMatchOptionsFor('pro').margin = 1; // returns copies
    expect(chordMatchOptionsFor('pro').margin).toBe(p.margin);
  });
});
