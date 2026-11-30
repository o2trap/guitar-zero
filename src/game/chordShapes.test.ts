import { describe, expect, it } from 'vitest';
import { ALL_CHORD_LABELS, CHORD_SHAPES, STANDARD_TUNING_PC, chordShape } from './chordShapes';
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

  it.each(Object.values(CHORD_SHAPES))('$name sounds the right triad with the root in the bass', (s) => {
    const root = NOTE_NAMES.indexOf(s.name.replace('m', '') as (typeof NOTE_NAMES)[number]);
    const minor = s.name.endsWith('m');
    const expected = new Set([root, (root + (minor ? 3 : 4)) % 12, (root + 7) % 12]);
    const sounded: number[] = [];
    s.frets.forEach((f, i) => {
      if (f >= 0) sounded.push((STANDARD_TUNING_PC[i] + f) % 12);
    });
    expect(new Set(sounded)).toEqual(expected);
    expect(sounded[0]).toBe(root);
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
  });

  it('normalises flats and extensions, rejects N', () => {
    expect(chordShape('Bb')?.name).toBe('A#');
    expect(chordShape('Ebm')?.name).toBe('D#m');
    expect(chordShape('Am7')?.name).toBe('Am');
    expect(chordShape('C:min')?.name).toBe('Cm');
    expect(chordShape('G7')?.name).toBe('G');
    expect(chordShape('N')).toBeNull();
    expect(chordShape('')).toBeNull();
    expect(chordShape('X')).toBeNull();
  });
});
