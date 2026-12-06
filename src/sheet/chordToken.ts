/**
 * Chord-symbol grammar for pasted chord sheets (pure).
 *
 *   chord   := root quality? ("/" bass)?   |   "N.C." (no chord)
 *   root    := A–G with optional # / b (also ♯ ♭)
 *   quality := m, min, maj7, M7, 7, m7, sus2/sus4, add9, dim, aug, 6, 9, m9, 11, 13, … (see QUALITY_MAP)
 *
 * Every chord maps onto the game's vocabulary — root (sharps only) + one of
 * '' (major) | 'm' | '7' | 'maj7' | 'm7', or "N" — while the original text is kept for display:
 *   slash → base chord, sus → major, dim → minor, aug → major, 9/11/13 → 7, add9 → major,
 *   m9/m11 → m7, maj9 → maj7, m7b5 → m7, 6 → major, m6 → minor, power chord (5) → major.
 */
import type { ChordLabel } from '../types';

export type VocabQuality = '' | 'm' | '7' | 'maj7' | 'm7';
export const VOCAB_QUALITIES: readonly VocabQuality[] = ['', 'm', '7', 'maj7', 'm7'];
export const SHARP_ROOTS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
export const NO_CHORD_LABEL: ChordLabel = 'N';

const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Qualities that ARE in the vocabulary (no simplification needed). */
const EXACT = new Set(['', 'maj', 'M', 'major', 'm', 'min', 'mi', '-', 'minor', '7', 'dom7', 'maj7', 'M7', 'Maj7', 'ma7', 'Δ', 'Δ7', 'm7', 'min7', 'mi7', '-7']);

const GROUPS: Record<VocabQuality, string[]> = {
  '': ['', 'maj', 'M', 'major', '5', 'sus', 'sus2', 'sus4', 'sus2sus4', '2', '4', 'add9', 'add2', 'add4', 'add11', '6', '69', 'M6', 'maj6', '6add9', 'aug', '+', '+5', '#5', 'aug5'],
  m: ['m', 'min', 'mi', '-', 'minor', 'dim', '°', 'dim7', '°7', 'o7', 'm6', 'min6', 'm69', 'madd9', 'madd2', 'madd11', 'mmaj7', 'mM7', 'minmaj7', 'm#5', 'msus', 'msus4', 'msus2', 'm5'],
  '7': ['7', 'dom7', 'dom', '9', '11', '13', '7sus', '7sus4', '7sus2', '9sus4', '9sus', '13sus4', '7b9', '7#9', '7b5', '7#5', '7#11', '7b13', '7+5', '7-5', '7-9', '7+9', 'aug7', '+7', '7+', '7alt', 'alt', '7add13', '7add11', '7add6', '9b5', '9#5', '9#11', '13b9', '13#11'],
  maj7: ['maj7', 'M7', 'Maj7', 'ma7', 'Δ', 'Δ7', 'maj9', 'M9', 'Maj9', 'ma9', 'maj11', 'maj13', 'M13', 'maj7#11', 'maj7#5', 'maj7b5', 'maj7sus2', 'maj7sus4', 'M7sus4', 'Δ9'],
  m7: ['m7', 'min7', 'mi7', '-7', 'm9', 'min9', 'mi9', '-9', 'm11', 'min11', '-11', 'm13', 'min13', 'm7b5', 'ø', 'ø7', 'm7-5', 'min7b5', '-7b5', 'm7add11', 'm7b9', 'm7#5', 'm7sus4'],
};

const QUALITY_MAP = new Map<string, VocabQuality>();
for (const q of VOCAB_QUALITIES) for (const k of GROUPS[q]) QUALITY_MAP.set(k, q);
/** Case-insensitive fallback ("MAJ7", "Sus4", "DIM"), without the case-critical M / m spellings. */
const LOWER_MAP = new Map<string, VocabQuality>();
for (const [k, v] of QUALITY_MAP) {
  if (/^M(?!aj)/.test(k)) continue; // "M7", "M9", "M6", "M13", "M7sus4": capital M means major
  if (!LOWER_MAP.has(k.toLowerCase())) LOWER_MAP.set(k.toLowerCase(), v);
}

export interface ChordToken {
  /** Token as written (trimmed, wrapping parentheses / trailing punctuation removed). */
  written: string;
  /** True for N.C. / NC / N/C. */
  noChord: boolean;
  /** Root pitch class 0..11 (C = 0); -1 for no chord. */
  root: number;
  /** Quality text as written, after the root and before any slash ("maj7", "sus4", ""). */
  quality: string;
  /** Bass pitch class for slash chords, else null. */
  bass: number | null;
  /** Nearest vocabulary quality. */
  vocab: VocabQuality;
  /** True when the quality had to change to fit the vocabulary (dim → m, sus4 → major…). Slash basses don't count. */
  simplified: boolean;
}

const NO_CHORD_RE = /^\(?\s*(?:n\.?\s?c\.?|n\/c|no\s+chord)\s*\)?$/i;
const CHORD_RE = /^([A-G])([#b♯♭]?)([^/]*?)(?:\/([A-G])([#b♯♭]?))?$/;

function pcOf(letter: string, accidental: string): number {
  let pc = LETTER_PC[letter];
  if (accidental === '#' || accidental === '♯') pc += 1;
  else if (accidental === 'b' || accidental === '♭') pc -= 1;
  return mod12(pc);
}

export function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

function lookupQuality(q: string): VocabQuality | undefined {
  return QUALITY_MAP.get(q) ?? LOWER_MAP.get(q.toLowerCase());
}

/**
 * Parse one chord symbol. Returns null when the token is not a chord (so it can be used to tell
 * chord lines from lyric lines). Lower-case roots are rejected on purpose ("am" is a lyric).
 */
export function parseChordToken(raw: string): ChordToken | null {
  let t = raw.trim();
  if (!t) return null;
  if (NO_CHORD_RE.test(t)) return { written: t.replace(/^\(|\)$/g, ''), noChord: true, root: -1, quality: '', bass: null, vocab: '', simplified: false };
  // "(G)" passing chord, "C*" annotated, "Am," in a comma list.
  t = t.replace(/[,;*!]+$/, '');
  if (/^\(.*\)$/.test(t)) t = t.slice(1, -1).trim();
  t = t.replace(/\.+$/, '');
  if (!t || t.length > 16) return null;
  // C6/9 is a quality, not a slash chord; C(add9) / Cm(maj7) parenthesised extensions.
  const norm = t.replace(/6\/9/, '69').replace(/\(([^)]*)\)/g, '$1');
  const m = CHORD_RE.exec(norm);
  if (!m) return null;
  const quality = m[3].trim();
  const vocab = lookupQuality(quality);
  if (vocab === undefined) return null;
  return {
    written: t,
    noChord: false,
    root: pcOf(m[1], m[2]),
    quality,
    bass: m[4] ? pcOf(m[4], m[5] ?? '') : null,
    vocab,
    simplified: !EXACT.has(quality),
  };
}

/** Game label for a root + vocabulary quality, e.g. (10, 'm7') → "A#m7". */
export function vocabLabel(root: number, vocab: VocabQuality): ChordLabel {
  return SHARP_ROOTS[mod12(root)] + vocab;
}

/** The chord transposed by `semitones`, spelled with sharps, keeping its written quality and bass ("Bbmaj7/D" +2 → "Cmaj7/E"). */
export function spellTransposed(tok: ChordToken, semitones: number): string {
  if (tok.noChord) return 'N.C.';
  const bass = tok.bass === null ? '' : `/${SHARP_ROOTS[mod12(tok.bass + semitones)]}`;
  return SHARP_ROOTS[mod12(tok.root + semitones)] + tok.quality + bass;
}

/** The game label of the chord transposed by `semitones` ("N" for no chord). */
export function labelTransposed(tok: ChordToken, semitones: number): ChordLabel {
  return tok.noChord ? NO_CHORD_LABEL : vocabLabel(tok.root + semitones, tok.vocab);
}

/** Normalise any chord text to a game label, or null if it isn't a chord ("Bb7sus4" → "A#7", "N.C." → "N"). */
export function toVocabLabel(text: string): ChordLabel | null {
  if (text.trim() === 'N') return NO_CHORD_LABEL;
  const tok = parseChordToken(text);
  return tok ? labelTransposed(tok, 0) : null;
}

/** Transpose a game label ("A#m7" +2 → "Cm7"); "N" and unparseable labels are returned unchanged. */
export function transposeLabel(label: ChordLabel, semitones: number): ChordLabel {
  if (label === NO_CHORD_LABEL) return label;
  const tok = parseChordToken(label);
  return tok ? labelTransposed(tok, semitones) : label;
}
