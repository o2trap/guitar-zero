/**
 * Guitar chord shapes (standard tuning E A D G B e) for all 24 major/minor triads.
 *
 * `frets` are ABSOLUTE fret numbers per string, low E → high e (-1 = muted,
 * 0 = open). `fingers` 0 = none, 1 = index … 4 = pinky. `baseFret` is the
 * first fret shown in a diagram (1 for open shapes). `barre` strings use the
 * same 0-based index (0 = low E, 5 = high e).
 *
 * Shapes chosen for beginners: open chords where a common one exists,
 * otherwise the E- or A-shape barre. Every shape has the root as its lowest
 * sounding note.
 */
import type { ChordLabel } from '../types';
import { parseChord } from './chordColors';

export interface Barre {
  fret: number;
  /** First string covered (0 = low E). */
  fromString: number;
  /** Last string covered (5 = high e). */
  toString: number;
}

export interface ChordShape {
  name: string;
  frets: [number, number, number, number, number, number];
  fingers: [number, number, number, number, number, number];
  baseFret: number;
  barre?: Barre;
}

type F6 = ChordShape['frets'];

/** E-shape barre (root on low E) with the barre at `fret`. */
function eShape(name: string, fret: number, minor: boolean): ChordShape {
  return minor
    ? { name, frets: [fret, fret + 2, fret + 2, fret, fret, fret], fingers: [1, 3, 4, 1, 1, 1], baseFret: fret, barre: { fret, fromString: 0, toString: 5 } }
    : { name, frets: [fret, fret + 2, fret + 2, fret + 1, fret, fret], fingers: [1, 3, 4, 2, 1, 1], baseFret: fret, barre: { fret, fromString: 0, toString: 5 } };
}

/** A-shape barre (root on A string) with the barre at `fret`. */
function aShape(name: string, fret: number, minor: boolean): ChordShape {
  return minor
    ? { name, frets: [-1, fret, fret + 2, fret + 2, fret + 1, fret], fingers: [0, 1, 3, 4, 2, 1], baseFret: fret, barre: { fret, fromString: 1, toString: 5 } }
    : { name, frets: [-1, fret, fret + 2, fret + 2, fret + 2, fret], fingers: [0, 1, 2, 3, 4, 1], baseFret: fret, barre: { fret, fromString: 1, toString: 5 } };
}

function open(name: string, frets: F6, fingers: ChordShape['fingers']): ChordShape {
  return { name, frets, fingers, baseFret: 1 };
}

const SHAPES: ChordShape[] = [
  // Majors
  open('C', [-1, 3, 2, 0, 1, 0], [0, 3, 2, 0, 1, 0]),
  aShape('C#', 4, false),
  open('D', [-1, -1, 0, 2, 3, 2], [0, 0, 0, 1, 3, 2]),
  aShape('D#', 6, false),
  open('E', [0, 2, 2, 1, 0, 0], [0, 2, 3, 1, 0, 0]),
  eShape('F', 1, false),
  eShape('F#', 2, false),
  open('G', [3, 2, 0, 0, 0, 3], [2, 1, 0, 0, 0, 3]),
  eShape('G#', 4, false),
  open('A', [-1, 0, 2, 2, 2, 0], [0, 0, 1, 2, 3, 0]),
  aShape('A#', 1, false),
  aShape('B', 2, false),
  // Minors
  aShape('Cm', 3, true),
  aShape('C#m', 4, true),
  open('Dm', [-1, -1, 0, 2, 3, 1], [0, 0, 0, 2, 3, 1]),
  aShape('D#m', 6, true),
  open('Em', [0, 2, 2, 0, 0, 0], [0, 2, 3, 0, 0, 0]),
  eShape('Fm', 1, true),
  eShape('F#m', 2, true),
  eShape('Gm', 3, true),
  eShape('G#m', 4, true),
  open('Am', [-1, 0, 2, 2, 1, 0], [0, 0, 2, 3, 1, 0]),
  aShape('A#m', 1, true),
  aShape('Bm', 2, true),
];

export const CHORD_SHAPES: Readonly<Record<string, ChordShape>> = Object.freeze(
  Object.fromEntries(SHAPES.map((s) => [s.name, s])),
);

/** All 24 canonical labels (sharps naming). */
export const ALL_CHORD_LABELS: readonly string[] = SHAPES.map((s) => s.name);

/** Open-string pitch classes, low E → high e. */
export const STANDARD_TUNING_PC = [4, 9, 2, 7, 11, 4] as const;

/**
 * Shape for a chord label. Flats and extensions are reduced to the matching
 * triad ("Bb" → A#, "Am7" → Am). Returns null for "N" / unknown.
 */
export function chordShape(chord: ChordLabel): ChordShape | null {
  const p = parseChord(chord);
  if (!p) return null;
  return CHORD_SHAPES[p.label] ?? null;
}
