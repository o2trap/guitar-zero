import { describe, expect, it } from 'vitest';
import { NOTE_NAMES, NO_CHORD_COLOR, chordFamilyColor, chordQuality, hexHue, parseChord } from './chordColors';

const hueDist = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
};

describe('chordColors', () => {
  it('returns hex colours', () => {
    for (const n of NOTE_NAMES) {
      expect(chordFamilyColor(n, false)).toMatch(/^#[0-9a-f]{6}$/i);
      expect(chordFamilyColor(`${n}m`, true)).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('gives each root a distinct hue (≥ 25° apart) on the neon wheel', () => {
    const hues = NOTE_NAMES.map((n) => hexHue(chordFamilyColor(n, false)));
    for (let i = 0; i < hues.length; i++)
      for (let j = i + 1; j < hues.length; j++) expect(hueDist(hues[i], hues[j])).toBeGreaterThanOrEqual(25);
  });

  it('minor is a related but different (cooler/darker) colour', () => {
    for (const n of NOTE_NAMES) {
      const maj = chordFamilyColor(n, false);
      const min = chordFamilyColor(`${n}m`, false);
      expect(min).not.toBe(maj);
      expect(hueDist(hexHue(maj), hexHue(min))).toBeLessThanOrEqual(16);
    }
  });

  it('colour-blind mode uses a different palette, still unique per chord', () => {
    const all = NOTE_NAMES.flatMap((n) => [n, `${n}m`]);
    const normal = all.map((c) => chordFamilyColor(c, false));
    const cb = all.map((c) => chordFamilyColor(c, true));
    expect(cb).not.toEqual(normal);
    expect(new Set(cb).size).toBe(24);
    expect(chordFamilyColor('C', true).toUpperCase()).toBe('#E69F00'); // Okabe-Ito orange
  });

  it('N / garbage → neutral colour', () => {
    expect(chordFamilyColor('N', false)).toBe(NO_CHORD_COLOR);
    expect(chordFamilyColor('', true)).toBe(NO_CHORD_COLOR);
  });

  it('chordQuality and parseChord', () => {
    expect(chordQuality('C')).toBe('major');
    expect(chordQuality('F#m')).toBe('minor');
    expect(chordQuality('Cmaj7')).toBe('major');
    expect(chordQuality('Bdim')).toBe('minor');
    expect(chordQuality('N')).toBe('none');
    expect(parseChord('Db')).toMatchObject({ root: 1, rootName: 'C#', label: 'C#' });
    expect(parseChord('Cb')).toMatchObject({ root: 11, label: 'B' });
    expect(parseChord('A#:min')).toMatchObject({ label: 'A#m', quality: 'minor' });
  });

  it('seventh chords share their triad family colour and report their type', () => {
    expect(chordFamilyColor('G7', false)).toBe(chordFamilyColor('G', false));
    expect(chordFamilyColor('Cmaj7', true)).toBe(chordFamilyColor('C', true));
    expect(chordFamilyColor('F#m7', false)).toBe(chordFamilyColor('F#m', false));
    expect(parseChord('G7')?.seventh).toBe('7');
    expect(parseChord('Cmaj7')?.seventh).toBe('maj7');
    expect(parseChord('A:min7')).toMatchObject({ label: 'Am', seventh: 'm7' });
    expect(parseChord('Am')?.seventh).toBeNull();
    expect(parseChord('C9')?.seventh).toBeNull();
  });

  it('flats map to the same colour as sharps', () => {
    expect(chordFamilyColor('Bb', false)).toBe(chordFamilyColor('A#', false));
  });
});
