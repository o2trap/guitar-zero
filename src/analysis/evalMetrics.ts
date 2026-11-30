/**
 * Chord-recognition evaluation helpers (used by tests and `scripts/eval-chords.mjs`).
 *
 * Metric: MIREX-style weighted chord symbol recall (WCSR): the fraction of reference time on which
 * the estimate is correct, after mapping both labels to a vocabulary. Reference time whose label
 * cannot be mapped to the vocabulary (e.g. "C:dim" under maj/min, "X") is excluded from the total.
 *
 *  - root:    same root pitch class (N matches N).
 *  - majmin:  same root + major/minor triad class (7, maj7, 9, 6... -> maj; m7, m9... -> min).
 *  - sevenths: same root + class in {maj, min, 7, maj7, m7} (9/11/13 -> 7, maj9 -> maj7, m9/m11 ->
 *             m7, 6/add9 -> triad). dim/aug/sus/hdim are excluded (like mir_eval "sevenths").
 *
 * Labels accepted (estimate or reference): the app's names ("C", "F#m", "A#7", "Cmaj7", "Dm7"),
 * flats ("Bb", "Ebm7"), slash chords ("F/A"; the bass note is ignored, like MIREX), Harte syntax
 * ("C:maj", "A:min7", "Bb:7", "C:maj/3", "D:sus4", "N", "X").
 */

export type TriadClass = 'maj' | 'min';
export type SeventhClass = 'maj' | 'min' | '7' | 'maj7' | 'm7';

export interface ParsedLabel {
  /** Pitch class 0..11 (C = 0), or -1 for "N". */
  root: number;
  /** null when the label cannot be expressed in the vocabulary (excluded from that metric). */
  triad: TriadClass | null;
  seventh: SeventhClass | null;
}

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Parse a chord label to evaluation classes. Returns null for "X" / unparseable labels. */
export function parseEvalLabel(label: string): ParsedLabel | null {
  const s = label.trim();
  if (s === 'N' || s === '' || s === 'N.C.' || s === 'NC') return { root: -1, triad: null, seventh: null };
  const m = /^([A-Ga-g])([#b♯♭]*)(.*)$/.exec(s);
  if (!m) return null;
  let root = LETTER[m[1].toUpperCase()];
  for (const ch of m[2]) root += ch === '#' || ch === '♯' ? 1 : -1;
  root = ((root % 12) + 12) % 12;
  // Drop the bass ("/3", "/E") and Harte's ":".
  let q = m[3].split('/')[0].replace(/^:/, '').trim();
  // Harte: "maj(9)", "min7(11)" -> ignore added-degree lists.
  q = q.replace(/\(.*\)$/, '');
  const { triad, seventh } = classify(q);
  return { root, triad, seventh };
}

function classify(q: string): { triad: TriadClass | null; seventh: SeventhClass | null } {
  const low = q.toLowerCase();
  // Harte shorthands + common pop spellings.
  if (q === '' || low === 'maj' || low === 'major' || low === 'add9' || low === 'maj6' || q === '6' || low === '69' || low === 'add2')
    return { triad: 'maj', seventh: 'maj' };
  if (low === 'min' || low === 'minor' || q === 'm' || q === '-' || low === 'min6' || q === 'm6' || low === 'madd9' || low === 'minadd9')
    return { triad: 'min', seventh: 'min' };
  if (q === '7' || q === '9' || q === '11' || q === '13' || low === 'dom7') return { triad: 'maj', seventh: '7' };
  if (low === 'maj7' || low === 'maj9' || low === 'maj11' || low === 'maj13' || q === 'M7' || q === 'Δ' || q === 'Δ7')
    return { triad: 'maj', seventh: 'maj7' };
  if (low === 'min7' || q === 'm7' || q === '-7' || low === 'min9' || q === 'm9' || low === 'min11' || q === 'm11' || low === 'min13' || q === 'm13')
    return { triad: 'min', seventh: 'm7' };
  if (low === 'minmaj7' || low === 'mmaj7' || low === 'min(maj7)') return { triad: 'min', seventh: null };
  if (/^7?(b9|#9|#11|b13|alt)/.test(low)) return { triad: 'maj', seventh: '7' };
  return { triad: null, seventh: null }; // dim, aug, sus, hdim7, dim7, 5 ...
}

export interface LabeledSegment {
  start: number;
  end: number;
  label: string;
}

export interface Wcsr {
  root: number;
  majmin: number;
  sevenths: number;
  /** Seconds of reference time evaluated under each metric. */
  totals: { root: number; majmin: number; sevenths: number };
}

/**
 * Weighted chord symbol recall of `estimate` against `reference`, sampled every `step` seconds over
 * [0, max reference end). Gaps in either list count as "N".
 */
export function wcsr(reference: readonly LabeledSegment[], estimate: readonly LabeledSegment[], step = 0.01): Wcsr {
  const end = reference.reduce((m, s) => Math.max(m, s.end), 0);
  const refAt = cursor(reference);
  const estAt = cursor(estimate);
  const hit = { root: 0, majmin: 0, sevenths: 0 };
  const tot = { root: 0, majmin: 0, sevenths: 0 };
  for (let t = step / 2; t < end; t += step) {
    const r = refAt(t);
    if (!r) continue; // "X" / unparseable reference: excluded everywhere
    const e = estAt(t) ?? { root: -1, triad: null, seventh: null };
    const rN = r.root < 0;
    const eN = e.root < 0;
    tot.root += step;
    if (rN ? eN : !eN && e.root === r.root) hit.root += step;
    if (rN || r.triad) {
      tot.majmin += step;
      if (rN ? eN : !eN && e.root === r.root && e.triad === r.triad) hit.majmin += step;
    }
    if (rN || r.seventh) {
      tot.sevenths += step;
      if (rN ? eN : !eN && e.root === r.root && e.seventh === r.seventh) hit.sevenths += step;
    }
  }
  const ratio = (k: keyof typeof hit) => (tot[k] > 0 ? hit[k] / tot[k] : 0);
  return { root: ratio('root'), majmin: ratio('majmin'), sevenths: ratio('sevenths'), totals: tot };
}

/** Returns a function t -> parsed label at time t (monotonic t for O(1) amortised lookups). */
function cursor(segments: readonly LabeledSegment[]): (t: number) => ParsedLabel | null {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const parsed = sorted.map((s) => parseEvalLabel(s.label));
  let i = 0;
  const N: ParsedLabel = { root: -1, triad: null, seventh: null };
  return (t) => {
    while (i < sorted.length && sorted[i].end <= t) i++;
    if (i >= sorted.length || sorted[i].start > t) return N;
    return parsed[i];
  };
}

/**
 * Parse a `.lab` file: one segment per line, "start end label" separated by whitespace (Harte or
 * simple labels). Blank lines and lines starting with "#" are ignored.
 */
export function parseLab(text: string): LabeledSegment[] {
  const out: LabeledSegment[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const start = Number(parts[0]);
    const end = Number(parts[1]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    out.push({ start, end, label: parts.slice(2).join(' ') });
  }
  return out;
}

/** Convert `{time, duration, chord}` events to labeled segments. */
export function eventsToSegments(events: ReadonlyArray<{ time: number; duration: number; chord: string }>): LabeledSegment[] {
  return events.map((e) => ({ start: e.time, end: e.time + e.duration, label: e.chord }));
}
