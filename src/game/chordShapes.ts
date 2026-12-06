/**
 * Guitar chord shapes (standard tuning E A D G B e) for all 24 major/minor triads and all 36
 * seventh chords (12 roots x 7 / maj7 / m7, labels "G7", "Cmaj7", "F#m7").
 *
 * `frets` are ABSOLUTE fret numbers per string, low E → high e (-1 = muted,
 * 0 = open). `fingers` 0 = none, 1 = index … 4 = pinky. `baseFret` is the
 * first fret shown in a diagram (1 for open shapes). `barre` strings use the
 * same 0-based index (0 = low E, 5 = high e).
 *
 * Shapes chosen for beginners: open chords where a common one exists,
 * otherwise the E- or A-shape barre. Every shape has the root as its lowest
 * sounding note. Seventh shapes may omit the fifth (e.g. open C7 / B7 style).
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

function open(name: string, frets: F6, fingers: ChordShape['fingers'], barre?: Barre): ChordShape {
  return barre ? { name, frets, fingers, baseFret: 1, barre } : { name, frets, fingers, baseFret: 1 };
}

type Seventh = '7' | 'maj7' | 'm7';

/** E-shape seventh barre (root on low E) at `fret`. */
function eShape7(name: string, fret: number, q: Seventh): ChordShape {
  const f = fret;
  if (q === 'maj7') {
    // R x 7 3 5 x: no barre, low E and B strings at the base fret.
    return { name, frets: [f, -1, f + 1, f + 1, f, -1], fingers: [1, 0, 3, 4, 2, 0], baseFret: f };
  }
  const full = { fret: f, fromString: 0, toString: 5 };
  return q === '7'
    ? { name, frets: [f, f + 2, f, f + 1, f, f], fingers: [1, 3, 1, 2, 1, 1], baseFret: f, barre: full }
    : { name, frets: [f, f + 2, f, f, f, f], fingers: [1, 3, 1, 1, 1, 1], baseFret: f, barre: full };
}

/** A-shape seventh barre (root on the A string) at `fret`. */
function aShape7(name: string, fret: number, q: Seventh): ChordShape {
  const f = fret;
  const barre = { fret: f, fromString: 1, toString: 5 };
  if (q === '7') return { name, frets: [-1, f, f + 2, f, f + 2, f], fingers: [0, 1, 3, 1, 4, 1], baseFret: f, barre };
  if (q === 'maj7') return { name, frets: [-1, f, f + 2, f + 1, f + 2, f], fingers: [0, 1, 3, 2, 4, 1], baseFret: f, barre };
  return { name, frets: [-1, f, f + 2, f, f + 1, f], fingers: [0, 1, 3, 1, 2, 1], baseFret: f, barre };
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

const SEVENTH_SHAPES: ChordShape[] = [
  // Dominant 7ths
  open('C7', [-1, 3, 2, 3, 1, 0], [0, 3, 2, 4, 1, 0]),
  aShape7('C#7', 4, '7'),
  open('D7', [-1, -1, 0, 2, 1, 2], [0, 0, 0, 2, 1, 3]),
  aShape7('D#7', 6, '7'),
  open('E7', [0, 2, 0, 1, 0, 0], [0, 2, 0, 1, 0, 0]),
  eShape7('F7', 1, '7'),
  eShape7('F#7', 2, '7'),
  open('G7', [3, 2, 0, 0, 0, 1], [3, 2, 0, 0, 0, 1]),
  eShape7('G#7', 4, '7'),
  open('A7', [-1, 0, 2, 0, 2, 0], [0, 0, 2, 0, 3, 0]),
  aShape7('A#7', 1, '7'),
  open('B7', [-1, 2, 1, 2, 0, 2], [0, 2, 1, 3, 0, 4]),
  // Major 7ths
  open('Cmaj7', [-1, 3, 2, 0, 0, 0], [0, 3, 2, 0, 0, 0]),
  aShape7('C#maj7', 4, 'maj7'),
  open('Dmaj7', [-1, -1, 0, 2, 2, 2], [0, 0, 0, 1, 2, 3]),
  aShape7('D#maj7', 6, 'maj7'),
  open('Emaj7', [0, 2, 1, 1, 0, 0], [0, 3, 1, 2, 0, 0]),
  open('Fmaj7', [-1, -1, 3, 2, 1, 0], [0, 0, 3, 2, 1, 0]),
  eShape7('F#maj7', 2, 'maj7'),
  open('Gmaj7', [3, 2, 0, 0, 0, 2], [3, 2, 0, 0, 0, 1]),
  eShape7('G#maj7', 4, 'maj7'),
  open('Amaj7', [-1, 0, 2, 1, 2, 0], [0, 0, 2, 1, 3, 0]),
  aShape7('A#maj7', 1, 'maj7'),
  aShape7('Bmaj7', 2, 'maj7'),
  // Minor 7ths
  aShape7('Cm7', 3, 'm7'),
  aShape7('C#m7', 4, 'm7'),
  open('Dm7', [-1, -1, 0, 2, 1, 1], [0, 0, 0, 2, 1, 1], { fret: 1, fromString: 4, toString: 5 }),
  aShape7('D#m7', 6, 'm7'),
  open('Em7', [0, 2, 0, 0, 0, 0], [0, 2, 0, 0, 0, 0]),
  eShape7('Fm7', 1, 'm7'),
  eShape7('F#m7', 2, 'm7'),
  eShape7('Gm7', 3, 'm7'),
  eShape7('G#m7', 4, 'm7'),
  open('Am7', [-1, 0, 2, 0, 1, 0], [0, 0, 2, 0, 1, 0]),
  aShape7('A#m7', 1, 'm7'),
  aShape7('Bm7', 2, 'm7'),
];

/** Every shape, triads and sevenths, by canonical label. */
export const CHORD_SHAPES: Readonly<Record<string, ChordShape>> = Object.freeze(
  Object.fromEntries([...SHAPES, ...SEVENTH_SHAPES].map((s) => [s.name, s])),
);

/** All 24 canonical triad labels (sharps naming). */
export const ALL_CHORD_LABELS: readonly string[] = SHAPES.map((s) => s.name);

/** All 36 canonical seventh-chord labels ("C7", "Cmaj7", "Cm7", ...). */
export const SEVENTH_CHORD_LABELS: readonly string[] = SEVENTH_SHAPES.map((s) => s.name);

/** Open-string pitch classes, low E → high e. */
export const STANDARD_TUNING_PC = [4, 9, 2, 7, 11, 4] as const;

/**
 * Shape for a chord label. Flats are normalised ("Bb7" → A#7); 7 / maj7 / m7 chords get their own
 * shape; other extensions are reduced to the matching triad ("Am9" → Am, "Csus4" → C).
 * Returns null for "N" / unknown.
 */
export function chordShape(chord: ChordLabel): ChordShape | null {
  const p = parseChord(chord);
  if (!p) return null;
  return (p.seventh ? CHORD_SHAPES[p.rootName + p.seventh] : undefined) ?? CHORD_SHAPES[p.label] ?? null;
}
