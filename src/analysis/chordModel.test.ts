import { describe, expect, it } from 'vitest';
import {
  chordStates,
  chordTemplate,
  decodeChords,
  diatonicWeight,
  emissionLogLik,
  keyFromChords,
  keyFromProfile,
  type DecodeInput,
} from './chordModel';

const PC: Record<string, number> = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };

/** Frames with chord notes in the treble and `bass` (default root) in the bass. */
function frames(spec: Array<[notes: string[], bass: string | null, n: number]>, beat = 0.5): DecodeInput {
  const total = spec.reduce((s, x) => s + x[2], 0);
  const treble = new Float32Array(total * 12);
  const bass = new Float32Array(total * 12);
  const silent = new Uint8Array(total);
  let f = 0;
  for (const [notes, b, n] of spec) {
    for (let k = 0; k < n; k++, f++) {
      if (!notes.length) silent[f] = 1;
      for (const note of notes) treble[f * 12 + PC[note]] += 1;
      if (b) bass[f * 12 + PC[b]] = 1;
    }
  }
  return { treble, bass, silent, durations: new Float32Array(total).fill(beat) };
}

describe('chord templates', () => {
  it('are unit-norm and peak on chord tones', () => {
    const t = chordTemplate(7, '7', 0.2); // G7: G B D F
    let n = 0;
    for (const v of t) n += v * v;
    expect(n).toBeCloseTo(1, 5);
    for (const pc of [7, 11, 2, 5]) expect(t[pc]).toBeGreaterThan(0.3);
    expect(t[1]).toBe(0);
  });

  it('vocabulary: N + 12 x 5 (sevenths) or 12 x 2 (majmin), sharps naming', () => {
    const s = chordStates('sevenths');
    expect(s).toHaveLength(61);
    expect(s[0].label).toBe('N');
    expect(s.map((x) => x.label)).toEqual(expect.arrayContaining(['C', 'A#m', 'G7', 'Cmaj7', 'F#m7']));
    expect(chordStates('majmin')).toHaveLength(25);
  });
});

describe('decodeChords', () => {
  it('decodes triads and sevenths, and N on silence', () => {
    const input = frames([
      [[], null, 2],
      [['C', 'E', 'G'], 'C', 4],
      [['G', 'B', 'D', 'F'], 'G', 4],
      [['A', 'C', 'E', 'G'], 'A', 4],
      [['F', 'A', 'C', 'E'], 'F', 4],
    ]);
    const { labels, confidence } = decodeChords(input, null);
    expect(labels).toEqual([...Array(2).fill('N'), ...Array(4).fill('C'), ...Array(4).fill('G7'), ...Array(4).fill('Am7'), ...Array(4).fill('Fmaj7')]);
    for (let i = 2; i < labels.length; i++) {
      expect(confidence[i]).toBeGreaterThan(0);
      expect(confidence[i]).toBeLessThanOrEqual(1);
    }
  });

  it('uses the bass: A C E G over A is Am7; an inversion (F/A) resolves to its root chord', () => {
    const am7 = decodeChords(frames([[['A', 'C', 'E', 'G'], 'A', 4]]), null).labels;
    expect(new Set(am7)).toEqual(new Set(['Am7']));
    // An inversion still resolves to its root chord: F/A.
    const fOverA = decodeChords(frames([[['F', 'A', 'C'], 'A', 4]]), null).labels;
    expect(new Set(fOverA)).toEqual(new Set(['F']));
  });

  it('Viterbi removes one-frame flicker that frame-wise argmax keeps', () => {
    const input = frames([
      [['C', 'E', 'G'], 'C', 4],
      [['C', 'E', 'G'], 'C', 1], // overwritten below with an ambiguous, noisy frame
      [['C', 'E', 'G'], 'C', 4],
    ]);
    // A passing A in the melody + a bass approach note: frame-wise it reads as Am.
    input.treble.set([1, 0, 0, 0, 0.9, 0, 0, 0.3, 0, 1.2, 0, 0], 4 * 12);
    input.bass.set([0.4, 0, 0, 0, 0, 0, 0, 0, 0, 0.6, 0, 0], 4 * 12);
    expect(decodeChords(input, null, { viterbi: false }).labels[4]).toBe('Am');
    expect(new Set(decodeChords(input, null).labels)).toEqual(new Set(['C']));
  });

  it('low tonal salience leans to N (drum-only intro)', () => {
    const input = frames([
      [['F#'], 'C', 4], // e.g. a snare resonance + kick: one or two pitch classes, little energy
      [['C', 'E', 'G'], 'C', 4],
    ]);
    input.salience = Float32Array.from([0.05, 0.05, 0.05, 0.05, 1, 1, 1, 1]);
    const { labels } = decodeChords(input, null);
    expect(labels.slice(0, 4)).toEqual(['N', 'N', 'N', 'N']);
    expect(labels.slice(4)).toEqual(['C', 'C', 'C', 'C']);
  });

  it('emissionLogLik exposes the HMM scores (no key prior), N first', () => {
    const input = frames([[['G', 'B', 'D'], 'G', 2]]);
    const { vocab, logLik } = emissionLogLik(input);
    expect(vocab[0]).toBe('N');
    expect(logLik).toHaveLength(2 * vocab.length);
    const row = Array.from(logLik.subarray(0, vocab.length));
    expect(vocab[row.indexOf(Math.max(...row))]).toBe('G');
  });
});

describe('keys', () => {
  it('diatonicWeight: in-key chords 1, one foreign note 0.4, else 0', () => {
    const C = { tonic: 0, minor: false, strength: 1 };
    expect(diatonicWeight(7, '7', C)).toBe(1); // G7
    expect(diatonicWeight(2, 'm7', C)).toBe(1); // Dm7
    expect(diatonicWeight(2, '7', C)).toBe(0.4); // D7 (F#)
    expect(diatonicWeight(7, 'maj7', C)).toBe(0.4); // Gmaj7 (F#)
    expect(diatonicWeight(1, '', C)).toBe(0); // C#
    const Am = { tonic: 9, minor: true, strength: 1 };
    expect(diatonicWeight(4, '7', Am)).toBe(1); // E7 (harmonic minor)
  });

  it('keyFromChords tells C from G (ii-V-I in C) and finds relative minor tonics', () => {
    const labels = ['Dm7', 'Dm7', 'G7', 'G7', 'Cmaj7', 'Cmaj7', 'Cmaj7', 'Am7'];
    const k = keyFromChords(labels, new Float32Array(labels.length).fill(1));
    expect(k).toMatchObject({ tonic: 0, minor: false });
    const minor = ['Am', 'Am', 'Dm', 'E7', 'Am', 'F', 'E7', 'Am'];
    expect(keyFromChords(minor, new Float32Array(minor.length).fill(1))).toMatchObject({ tonic: 9, minor: true });
    expect(keyFromChords(['N', 'N'], new Float32Array(2).fill(1))).toBeNull();
  });

  it('keyFromProfile: Krumhansl correlation on a pitch-class profile', () => {
    const p = new Float64Array(12);
    for (const pc of [7, 11, 2, 7, 0, 4, 7, 2, 6]) p[pc] += 1; // G major-ish
    expect(keyFromProfile(p)).toMatchObject({ tonic: 7, minor: false });
    expect(keyFromProfile(new Float64Array(12))).toBeNull();
  });
});

describe('real-guitar handling (ANALYSIS_VERSION 3)', () => {
  /** ANALYSIS_VERSION 2 behaviour: none of the v3 additions. */
  const V2 = { powerChordPenalty: null, thirdlessMajor: 0, weakSalience: 0, m7Penalty: undefined, keyPrior: 1 } as const;
  const C_MINOR = { tonic: 0, minor: true, strength: 1 };

  /** Like `frames`, with a per-segment salience (default 1). */
  function framesSal(spec: Array<[notes: string[], bass: string, n: number, salience?: number]>): DecodeInput {
    const input = frames(spec.map(([notes, b, n]) => [notes, b, n]));
    input.salience = new Float32Array(input.durations.length);
    let f = 0;
    for (const [, , n, sal = 1] of spec) for (let k = 0; k < n; k++) input.salience[f++] = sal;
    return input;
  }

  it('a power chord (root + fifth, no third) is reported as major, even in a minor key', () => {
    const c5 = frames([[['C', 'G'], 'C', 8]]);
    expect(decodeChords(c5, C_MINOR, V2).labels[0]).toBe('Cm'); // the v2 failure: key prior picks the minor
    expect(new Set(decodeChords(c5, C_MINOR).labels)).toEqual(new Set(['C']));
    // B5 in G major used to come out as Bm (diatonic) or Gmaj7 (contains B and F#).
    const b5 = frames([[['B', 'F#'], 'B', 8]]);
    expect(new Set(decodeChords(b5, { tonic: 7, minor: false, strength: 1 }).labels)).toEqual(new Set(['B']));
  });

  it('each fix works on its own: power-chord states, or third-less minor runs relabelled major', () => {
    const c5 = frames([[['C', 'G'], 'C', 8]]);
    expect(decodeChords(c5, C_MINOR, { ...V2, powerChordPenalty: 0.1 }).labels[0]).toBe('C');
    expect(decodeChords(c5, C_MINOR, { ...V2, thirdlessMajor: 0.1 }).labels[0]).toBe('C');
  });

  it('real minor chords stay minor', () => {
    expect(new Set(decodeChords(frames([[['C', 'D#', 'G'], 'C', 8]]), C_MINOR).labels)).toEqual(new Set(['Cm']));
    expect(new Set(decodeChords(frames([[['C', 'D#', 'G', 'A#'], 'C', 8]]), C_MINOR).labels)).toEqual(new Set(['Cm7']));
    // A weak but present minor third still counts.
    const weakThird = frames([[['C', 'G'], 'C', 8]]);
    for (let f = 0; f < 8; f++) weakThird.treble[f * 12 + 3] = 0.4;
    expect(decodeChords(weakThird, C_MINOR).labels[0]).toBe('Cm');
  });

  it('weak frames (staccato chops) keep the current chord; a strong frame or a real change still switches', () => {
    const chop = framesSal([[['C', 'E', 'G'], 'C', 4], [['G', 'B', 'D'], 'G', 1, 0.3], [['C', 'E', 'G'], 'C', 4]]);
    expect(decodeChords(chop, null, V2).labels[4]).toBe('G');
    expect(new Set(decodeChords(chop, null).labels)).toEqual(new Set(['C']));
    const strong = framesSal([[['C', 'E', 'G'], 'C', 4], [['G', 'B', 'D'], 'G', 1], [['C', 'E', 'G'], 'C', 4]]);
    expect(decodeChords(strong, null).labels[4]).toBe('G');
    const change = framesSal([[['C', 'E', 'G'], 'C', 4], [['G', 'B', 'D'], 'G', 4]]);
    expect(decodeChords(change, null).labels).toEqual(['C', 'C', 'C', 'C', 'G', 'G', 'G', 'G']);
  });

  it('emissionLogLik keeps the public vocabulary (power states are internal)', () => {
    const { vocab } = emissionLogLik(frames([[['C', 'G'], 'C', 1]]));
    expect(vocab).toEqual(chordStates('sevenths').map((s) => s.label));
  });
});
