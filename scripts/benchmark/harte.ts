/**
 * Harte chord syntax (as used by JAMS / MIREX .lab files) -> the game's chord vocabulary.
 *
 * Pure (no Node APIs) so Vitest can cover it. The reduction rules are NOT redefined here: Harte is
 * rewritten to a pop chord symbol and handed to `toVocabLabel` (src/sheet/chordToken.ts), so a
 * benchmark reference and a pasted chord sheet reduce the same way:
 *   maj/min/7/maj7/min7 kept; dim -> m, aug -> major, sus2/sus4 -> major, hdim7 -> m7, dim7 -> m,
 *   minmaj7 -> m, 9/11/13 -> 7, maj9/maj13 -> maj7, min9/min11/min13 -> m7, maj6 -> major,
 *   min6 -> m, 1/5 (root only / power chord) -> major. Bass notes are dropped.
 *
 * The MIREX metrics in src/analysis/evalMetrics.ts read Harte directly and EXCLUDE dim/aug/sus/...
 * reference time instead of reducing it; the benchmark reports both (see docs/BENCHMARK.md).
 */
import { SHARP_ROOTS, mod12, toVocabLabel } from '../../src/sheet/chordToken';

const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Harte shorthand -> chord-symbol quality understood by chordToken.ts. */
export const HARTE_SHORTHAND_TO_QUALITY: Readonly<Record<string, string>> = {
  maj: '',
  min: 'm',
  major: '',
  minor: 'm',
  dim: 'dim',
  aug: 'aug',
  maj7: 'maj7',
  min7: 'm7',
  '7': '7',
  dim7: 'dim7',
  hdim7: 'm7b5',
  minmaj7: 'mmaj7',
  maj6: '6',
  min6: 'm6',
  '9': '9',
  maj9: 'maj9',
  min9: 'm9',
  '11': '11',
  maj11: 'maj11',
  min11: 'm11',
  '13': '13',
  maj13: 'maj13',
  min13: 'm13',
  sus2: 'sus2',
  sus4: 'sus4',
  '1': '5',
  '5': '5',
};

export interface HarteChord {
  /** Pitch class 0..11. */
  root: number;
  /** Shorthand as written ("maj", "min7"...), '' when absent. */
  shorthand: string;
  /** Degree list inside parentheses ("b7", "*3", "9"), [] when absent. */
  degrees: string[];
  /** Bass as written after "/" (degree like "3", "b7", or a note), null when absent. */
  bass: string | null;
}

/** Root note text ("C", "Bb", "F#", "Cbb") -> pitch class, or null. */
export function notePc(note: string): number | null {
  const m = /^([A-Ga-g])([#b♯♭]*)$/.exec(note.trim());
  if (!m) return null;
  let pc = LETTER_PC[m[1].toUpperCase()];
  for (const ch of m[2]) pc += ch === '#' || ch === '♯' ? 1 : -1;
  return mod12(pc);
}

/** True when the label uses Harte syntax (has ":", a degree list or a degree bass). */
export function isHarte(label: string): boolean {
  return /:|\(|\/[#b]*\d/.test(label);
}

/** Parse a Harte label ("C:min7/b3", "Bb:(1,3,5)", "F#", "G/5"). Returns null for N, X or unparseable text. */
export function parseHarte(label: string): HarteChord | null {
  const m = /^([A-Ga-g][#b♯♭]*)(?::([^/(]*))?(?:\(([^)]*)\))?(?:\/([^/]+))?$/.exec(label.trim());
  if (!m) return null;
  const root = notePc(m[1]);
  if (root === null) return null;
  const degrees = m[3] ? m[3].split(',').map((d) => d.trim()).filter(Boolean) : [];
  return { root, shorthand: (m[2] ?? '').trim(), degrees, bass: m[4]?.trim() ?? null };
}

/** Quality implied by a bare degree list ("C:(1,b3,5,b7)" -> "m7"). */
export function qualityFromDegrees(degrees: readonly string[]): string {
  const has = new Set(degrees.filter((d) => !d.startsWith('*')));
  const minor = has.has('b3');
  const major = has.has('3');
  if (minor && has.has('b5')) return has.has('bb7') ? 'dim7' : has.has('b7') ? 'm7b5' : 'dim';
  if (major && has.has('#5')) return 'aug';
  if (minor) return has.has('b7') ? 'm7' : has.has('7') ? 'mmaj7' : 'm';
  if (major) return has.has('b7') ? '7' : has.has('7') ? 'maj7' : '';
  if (has.has('4')) return has.has('b7') ? '7sus4' : 'sus4';
  if (has.has('2') || has.has('9')) return 'sus2';
  return '5';
}

/**
 * Any reference chord label (Harte or a plain symbol like "Am7", "Bb") -> game label
 * ("C", "A#m", "G7", "Cmaj7", "Am7") or "N". Returns null for "X" / unknown / unparseable labels.
 */
export function harteToVocab(label: string): string | null {
  const s = label.trim();
  if (s === 'N' || s === 'N.C.' || s === 'NC' || s === '') return 'N';
  if (s === 'X') return null;
  if (!isHarte(s)) return toVocabLabel(s);
  const h = parseHarte(s);
  if (!h) return null;
  let quality: string | undefined;
  if (h.shorthand) quality = HARTE_SHORTHAND_TO_QUALITY[h.shorthand];
  else quality = h.degrees.length ? qualityFromDegrees(h.degrees) : '';
  if (quality === undefined) return null;
  return toVocabLabel(SHARP_ROOTS[h.root] + quality);
}
