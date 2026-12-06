/**
 * Chord-family colours.
 *
 * Default palette: a 12-hue neon wheel indexed CHROMATICALLY by root
 * (C=0 … B=11, 30° apart). Chromatic order means chords a fifth apart
 * (C→G, the most common move) land ~150° apart and contrast strongly.
 * Minor chords use the same hue nudged 15° toward blue, a little less
 * saturated and darker ("cooler").
 *
 * Colour-blind palette: built on Okabe-Ito (CVD-safe). Natural roots get the
 * seven Okabe-Ito colours; sharps use a lighter tint of the natural below;
 * minors a darker shade. Colour is never the only cue — the chord name is
 * always printed on the card and minor cards also get a dashed inner border.
 */
import type { ChordLabel } from '../types';

export type ChordQuality = 'major' | 'minor' | 'none';

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export interface ParsedChord {
  /** Pitch class 0..11 (C = 0). */
  root: number;
  /** Root spelled with sharps, e.g. "A#". */
  rootName: string;
  quality: 'major' | 'minor';
  /** Canonical triad label, e.g. "A#m". */
  label: string;
  /** Seventh type when the label is exactly a 7 / maj7 / m7 chord ("G7", "Cmaj7", "A:min7"), else null. */
  seventh: '7' | 'maj7' | 'm7' | null;
}

/**
 * Parse a chord label. Accepts sharps or flats ("Bb" → "A#"), and quality
 * spellings "m", "min", ":min", "maj", ":maj", plus extensions ("Am7" → minor,
 * "G7" → major, "Bdim" → minor; `seventh` tells 7 / maj7 / m7 apart). Returns null for "N" or
 * unparseable input. Seventh chords share their triad's colour family.
 */
export function parseChord(chord: ChordLabel): ParsedChord | null {
  if (!chord) return null;
  const m = /^\s*([A-Ga-g])([#b♯♭]?)(.*)$/.exec(chord);
  if (!m) return null;
  const letter = m[1].toUpperCase();
  let pc = LETTER_PC[letter];
  if (m[2] === '#' || m[2] === '♯') pc += 1;
  else if (m[2] === 'b' || m[2] === '♭') pc -= 1;
  pc = ((pc % 12) + 12) % 12;
  const rest = m[3].replace(/^[:\s]+/, '');
  const lower = rest.toLowerCase();
  const minor =
    lower.startsWith('min') ||
    lower.startsWith('dim') ||
    (rest.startsWith('m') && !lower.startsWith('maj')) ||
    rest.startsWith('-');
  const rootName = NOTE_NAMES[pc];
  const q = rest.split('/')[0];
  const seventh: ParsedChord['seventh'] =
    q === '7' || q === 'dom7'
      ? '7'
      : q === 'maj7' || q === 'M7' || q === 'Δ7'
        ? 'maj7'
        : q === 'm7' || q === 'min7' || q === '-7'
          ? 'm7'
          : null;
  return { root: pc, rootName, quality: minor ? 'minor' : 'major', label: rootName + (minor ? 'm' : ''), seventh };
}

export function chordQuality(chord: ChordLabel): ChordQuality {
  const p = parseChord(chord);
  return p ? p.quality : 'none';
}

/** Colour for "N" / unknown chords. */
export const NO_CHORD_COLOR = '#6b7080';

const OKABE_ITO_NATURAL: Record<number, string> = {
  0: '#E69F00', // C orange
  2: '#56B4E9', // D sky blue
  4: '#009E73', // E bluish green
  5: '#F0E442', // F yellow
  7: '#0072B2', // G blue
  9: '#D55E00', // A vermillion
  11: '#CC79A7', // B reddish purple
};

/** Hue (degrees) of a root on the neon wheel. C sits at hot pink-magenta. */
export function rootHue(root: number): number {
  return (((root * 30 + 320) % 360) + 360) % 360;
}

/** Hex colour (#rrggbb) for a chord. */
export function chordFamilyColor(chord: ChordLabel, colorBlind: boolean): string {
  const p = parseChord(chord);
  if (!p) return NO_CHORD_COLOR;
  return colorBlind ? cvdColor(p) : neonColor(p);
}

function neonColor(p: ParsedChord): string {
  const h = rootHue(p.root);
  if (p.quality === 'major') return hslToHex(h, 1, 0.62);
  // Nudge 15° toward blue (230°) along the shortest arc.
  const diff = ((230 - h + 540) % 360) - 180;
  const shifted = h + Math.sign(diff) * Math.min(15, Math.abs(diff));
  return hslToHex(shifted, 0.82, 0.52);
}

function cvdColor(p: ParsedChord): string {
  const natural = OKABE_ITO_NATURAL[p.root];
  let hex = natural ?? mix(OKABE_ITO_NATURAL[(p.root + 11) % 12], '#FFFFFF', 0.4);
  if (p.quality === 'minor') hex = mix(hex, '#000000', 0.28);
  return hex;
}

// ---------- colour helpers ----------

export function hslToHex(h: number, s: number, l: number): string {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

export function hexToRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const to = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

/** Linear mix of two hex colours, t = 0 → a, 1 → b. */
export function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

/** Hue in degrees (0..360) of a hex colour; used by tests. */
export function hexHue(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
