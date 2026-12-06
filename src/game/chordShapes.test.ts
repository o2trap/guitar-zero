import { describe, expect, it } from 'vitest';
import { ALL_CHORD_LABELS, CHORD_SHAPES, SEVENTH_CHORD_LABELS, STANDARD_TUNING_PC, chordShape, type ChordShape } from './chordShapes';
import { NOTE_NAMES } from './chordColors';

describe('chordShapes', () => {
  const labels = NOTE_NAMES.flatMap((n) => [n, `${n}m`]);

  it('covers all 24 major/minor triads', () => {
    expect(labels).toHaveLength(24);
    expect([...ALL_CHORD_LABELS].sort()).toEqual([...labels].sort());
    for (const l of labels) {
      const s = chordShape(l);
      expect(s, l).not.toBeNull();
      expect(s!.name).toBe(l);
    }
  });

  it.each(ALL_CHORD_LABELS.map((l) => CHORD_SHAPES[l]))('$name sounds the right triad with the root in the bass', (s) => {
    const root = NOTE_NAMES.indexOf(s.name.replace('m', '') as (typeof NOTE_NAMES)[number]);
    const minor = s.name.endsWith('m');
    const expected = new Set([root, (root + (minor ? 3 : 4)) % 12, (root + 7) % 12]);
    const sounded: number[] = [];
    s.frets.forEach((f, i) => {
      if (f >= 0) sounded.push((STANDARD_TUNING_PC[i] + f) % 12);
    });
    expect(new Set(sounded)).toEqual(expected);
    expect(sounded[0]).toBe(root);
    expectPlayable(s);
  });

  it('covers all 36 seventh chords (7, maj7, m7)', () => {
    const sevenths = NOTE_NAMES.flatMap((n) => [`${n}7`, `${n}maj7`, `${n}m7`]);
    expect([...SEVENTH_CHORD_LABELS].sort()).toEqual([...sevenths].sort());
    for (const l of sevenths) expect(chordShape(l)?.name).toBe(l);
  });

  it.each(SEVENTH_CHORD_LABELS.map((l) => CHORD_SHAPES[l]))('$name sounds root, 3rd and 7th (5th optional), root in the bass', (s) => {
    const m = /^([A-G]#?)(maj7|m7|7)$/.exec(s.name)!;
    const root = NOTE_NAMES.indexOf(m[1] as (typeof NOTE_NAMES)[number]);
    const third = (root + (m[2] === 'm7' ? 3 : 4)) % 12;
    const seventh = (root + (m[2] === 'maj7' ? 11 : 10)) % 12;
    const allowed = new Set([root, third, (root + 7) % 12, seventh]);
    const sounded: number[] = [];
    s.frets.forEach((f, i) => {
      if (f >= 0) sounded.push((STANDARD_TUNING_PC[i] + f) % 12);
    });
    for (const pc of sounded) expect(allowed.has(pc)).toBe(true);
    for (const pc of [root, third, seventh]) expect(sounded).toContain(pc);
    expect(sounded[0]).toBe(root);
    expectPlayable(s);
  });

  it('normalises flats and extensions, rejects N', () => {
    expect(chordShape('Bb')?.name).toBe('A#');
    expect(chordShape('Ebm')?.name).toBe('D#m');
    expect(chordShape('Am7')?.name).toBe('Am7');
    expect(chordShape('Bb7')?.name).toBe('A#7');
    expect(chordShape('C:min')?.name).toBe('Cm');
    expect(chordShape('G7')?.name).toBe('G7');
    expect(chordShape('A:min7')?.name).toBe('Am7');
    expect(chordShape('Am9')?.name).toBe('Am');
    expect(chordShape('Dsus4')?.name).toBe('D');
    expect(chordShape('N')).toBeNull();
    expect(chordShape('')).toBeNull();
    expect(chordShape('X')).toBeNull();
  });
});

function expectPlayable(s: ChordShape) {
  expect(s.frets).toHaveLength(6);
  expect(s.fingers).toHaveLength(6);
  s.frets.forEach((f, i) => {
    if (f <= 0) expect(s.fingers[i]).toBe(0);
    else {
      expect(s.fingers[i]).toBeGreaterThanOrEqual(1);
      expect(f).toBeGreaterThanOrEqual(s.baseFret);
      expect(f).toBeLessThan(s.baseFret + 4);
    }
  });
  if (s.barre) {
    for (let i = s.barre.fromString; i <= s.barre.toString; i++) expect(s.frets[i]).toBeGreaterThanOrEqual(s.barre.fret);
  }
}
