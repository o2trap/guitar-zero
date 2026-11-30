/**
 * Chord annotation readers for the benchmark (pure; no Node APIs): JAMS (GuitarSet), ARFF (AMUSE
 * style, AAM), MIREX .lab and simple delimited text. Everything ends up as `LabeledSegment[]`
 * (seconds + label), the format `wcsr()` in src/analysis/evalMetrics.ts consumes.
 *
 * The readers are deliberately tolerant and fail LOUDLY with a description of what was found, so a
 * dataset whose layout differs from what we expect can be fixed from the CI log alone.
 */
import type { LabeledSegment } from '../../src/analysis/evalMetrics';
import { parseLab } from '../../src/analysis/evalMetrics';
import { harteToVocab } from './harte';

// ---------------------------------------------------------------------------------------------
// JAMS
// ---------------------------------------------------------------------------------------------

export interface JamsChordAnnotation {
  /** Position among the file's `chord`-namespace annotations (0-based). */
  index: number;
  /** annotation_metadata + sandbox, compact JSON (used to tell lead-sheet from performed chords). */
  descriptor: string;
  segments: LabeledSegment[];
}

export interface JamsChords {
  /** file_metadata.duration when present. */
  duration: number | null;
  /** All annotations in the `chord` namespace (also `chord_harte`), in file order. */
  chords: JamsChordAnnotation[];
  /** Namespaces present in the file (for error messages). */
  namespaces: string[];
}

interface JamsObservation {
  time: number;
  duration: number;
  value: unknown;
}

/** Observations from either JAMS layout: a list of {time, duration, value} or a dict of arrays. */
function jamsObservations(data: unknown): JamsObservation[] {
  if (Array.isArray(data)) {
    return data.map((o) => ({ time: Number(o?.time), duration: Number(o?.duration), value: o?.value }));
  }
  if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    const t = d.time;
    const dur = d.duration;
    const v = d.value;
    if (Array.isArray(t) && Array.isArray(dur) && Array.isArray(v)) {
      return t.map((time, i) => ({ time: Number(time), duration: Number(dur[i]), value: v[i] }));
    }
    // JAMS 0.1 dense-ish: {time: {value: [...]}, ...}
    const tv = (t as { value?: unknown })?.value;
    const dv = (dur as { value?: unknown })?.value;
    const vv = (v as { value?: unknown })?.value;
    if (Array.isArray(tv) && Array.isArray(dv) && Array.isArray(vv)) {
      return tv.map((time, i) => ({ time: Number(time), duration: Number(dv[i]), value: vv[i] }));
    }
  }
  return [];
}

export function parseJamsChords(text: string): JamsChords {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`JAMS: not valid JSON (${(e as Error).message})`);
  }
  const root = doc as { annotations?: unknown; file_metadata?: { duration?: unknown } };
  if (!root || !Array.isArray(root.annotations)) throw new Error('JAMS: no "annotations" array');
  const durRaw = Number(root.file_metadata?.duration);
  const namespaces: string[] = [];
  const chords: JamsChordAnnotation[] = [];
  for (const a of root.annotations as Array<Record<string, unknown>>) {
    const ns = String(a?.namespace ?? '?');
    namespaces.push(ns);
    if (ns !== 'chord' && ns !== 'chord_harte') continue;
    const segments: LabeledSegment[] = [];
    for (const o of jamsObservations(a.data)) {
      if (!Number.isFinite(o.time) || !Number.isFinite(o.duration) || o.duration <= 0) continue;
      segments.push({ start: o.time, end: o.time + o.duration, label: String(o.value ?? 'X').trim() || 'X' });
    }
    segments.sort((x, y) => x.start - y.start);
    const descriptor = JSON.stringify({ annotation_metadata: a.annotation_metadata ?? null, sandbox: a.sandbox ?? null });
    chords.push({ index: chords.length, descriptor, segments });
  }
  return { duration: Number.isFinite(durRaw) && durRaw > 0 ? durRaw : null, chords, namespaces };
}

export type GuitarSetChordSource = 'performed' | 'leadsheet';

export interface GuitarSetChordPick {
  performed: JamsChordAnnotation;
  leadsheet: JamsChordAnnotation;
  /** How the two were told apart (logged once and stored in the JSON report). */
  rule: 'metadata' | 'position';
}

const LEADSHEET_RE = /lead\s*-?\s*sheet|instructed|written|score/i;
const PERFORMED_RE = /perform|infer|played|transcri|estimated/i;

/**
 * GuitarSet JAMS files carry two `chord` annotations: the chords written in the lead sheet the
 * player was given ("instructed") and the chords inferred from what was actually played
 * ("performed"). We tell them apart from their metadata when it says so unambiguously; otherwise
 * by position, following GuitarSet's own convention (and mirdata's loader): first = lead sheet,
 * second = performed/inferred.
 */
export function pickGuitarSetChords(j: JamsChords, fileName = 'JAMS'): GuitarSetChordPick {
  if (j.chords.length !== 2) {
    throw new Error(
      `${fileName}: expected exactly 2 "chord" annotations (lead sheet + performed), found ${j.chords.length}. ` +
        `Namespaces in file: [${j.namespaces.join(', ')}]. Chord annotation metadata: ${j.chords.map((c) => c.descriptor).join(' | ') || '(none)'}`,
    );
  }
  const isLead = j.chords.map((c) => LEADSHEET_RE.test(c.descriptor) && !PERFORMED_RE.test(c.descriptor));
  const isPerf = j.chords.map((c) => PERFORMED_RE.test(c.descriptor) && !LEADSHEET_RE.test(c.descriptor));
  for (const [li, pi] of [
    [0, 1],
    [1, 0],
  ]) {
    if (isLead[li] && isPerf[pi]) return { leadsheet: j.chords[li], performed: j.chords[pi], rule: 'metadata' };
  }
  return { leadsheet: j.chords[0], performed: j.chords[1], rule: 'position' };
}

// ---------------------------------------------------------------------------------------------
// ARFF (AMUSE / Weka)
// ---------------------------------------------------------------------------------------------

export interface ArffAttribute {
  name: string;
  /** Lower-cased type: numeric, real, integer, string, date, or "nominal" for {a,b,c}. */
  type: string;
}

export interface Arff {
  relation: string;
  attributes: ArffAttribute[];
  rows: string[][];
}

/** Split one ARFF/CSV line on commas, honouring '...' and "..." quoting. */
export function splitCsvLine(line: string, sep = ','): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && i + 1 < line.length) cur += line[++i];
      else if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === sep) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function parseArff(text: string): Arff {
  const attributes: ArffAttribute[] = [];
  const rows: string[][] = [];
  let relation = '';
  let inData = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('%')) continue;
    if (!inData) {
      const low = line.toLowerCase();
      if (low.startsWith('@relation')) relation = line.slice(9).trim().replace(/^['"]|['"]$/g, '');
      else if (low.startsWith('@attribute')) {
        const rest = line.slice(10).trim();
        const m = /^(?:'([^']*)'|"([^"]*)"|(\S+))\s+(.*)$/.exec(rest);
        if (!m) throw new Error(`ARFF: cannot read attribute line "${line}"`);
        const name = m[1] ?? m[2] ?? m[3];
        const typeText = m[4].trim();
        attributes.push({ name, type: typeText.startsWith('{') ? 'nominal' : typeText.split(/\s+/)[0].toLowerCase() });
      } else if (low.startsWith('@data')) inData = true;
      continue;
    }
    rows.push(splitCsvLine(line));
  }
  if (!attributes.length) throw new Error('ARFF: no @attribute lines (is this an ARFF file?)');
  return { relation, attributes, rows };
}

const isNumericType = (t: string) => t === 'numeric' || t === 'real' || t === 'integer';

function findAttr(attrs: readonly ArffAttribute[], re: RegExp, numeric: boolean | null): number {
  return attrs.findIndex((a) => re.test(a.name) && (numeric === null || isNumericType(a.type) === numeric));
}

/** Fill in missing segment ends from the next start; the last one gets the median segment length. */
function closeSegments(starts: Array<{ start: number; end: number | null; label: string }>): LabeledSegment[] {
  const sorted = [...starts].sort((a, b) => a.start - b.start);
  const gaps = sorted.slice(1).map((s, i) => s.start - sorted[i].start).filter((g) => g > 0).sort((a, b) => a - b);
  const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 1;
  const out: LabeledSegment[] = [];
  sorted.forEach((s, i) => {
    const end = s.end ?? (i + 1 < sorted.length ? sorted[i + 1].start : s.start + median);
    if (end > s.start) out.push({ start: s.start, end, label: s.label });
  });
  return out;
}

/**
 * Chord segments from an ARFF table. Columns are found by name: start (start/onset/time/begin),
 * end (end/offset/stop) or duration (dur/length), and the label (chord/label/value/name/symbol, or
 * root + type/quality columns, or the first string/nominal column).
 */
export function arffToSegments(arff: Arff, fileName = 'ARFF'): LabeledSegment[] {
  const a = arff.attributes;
  const describe = () => `${fileName}: relation "${arff.relation}", attributes [${a.map((x) => `${x.name}:${x.type}`).join(', ')}], first row [${(arff.rows[0] ?? []).join(', ')}]`;
  let startI = a.findIndex((x) => /start|onset|time|begin|position|^sec/i.test(x.name) && !/end|offset|stop|dur|length/i.test(x.name) && isNumericType(x.type));
  if (startI < 0) startI = a.findIndex((x) => isNumericType(x.type));
  const endI = findAttr(a, /end|offset|stop/i, true);
  const durI = findAttr(a, /dur|length/i, true);
  const rootI = findAttr(a, /root/i, false);
  const typeI = findAttr(a, /type|quality|kind|shorthand/i, false);
  let labelI = findAttr(a, /chord|label|value|name|symbol/i, false);
  if (labelI < 0 && !(rootI >= 0 && typeI >= 0)) labelI = a.findIndex((x) => !isNumericType(x.type));
  if (startI < 0 || (labelI < 0 && !(rootI >= 0 && typeI >= 0))) {
    throw new Error(`cannot find start-time and chord-label columns. ${describe()}`);
  }
  const starts: Array<{ start: number; end: number | null; label: string }> = [];
  for (const r of arff.rows) {
    const start = Number(r[startI]);
    if (!Number.isFinite(start)) continue;
    let end: number | null = null;
    if (endI >= 0 && endI !== startI) end = Number(r[endI]);
    else if (durI >= 0) end = start + Number(r[durI]);
    if (end !== null && !Number.isFinite(end)) end = null;
    const label = labelI >= 0 ? r[labelI] : `${r[rootI]}:${r[typeI]}`;
    if (label === undefined || label === '?') continue;
    starts.push({ start, end, label: label.trim() || 'X' });
  }
  if (!starts.length) throw new Error(`no usable rows. ${describe()}`);
  return closeSegments(starts);
}

// ---------------------------------------------------------------------------------------------
// .lab / delimited text
// ---------------------------------------------------------------------------------------------

/**
 * "start end label" (MIREX .lab, whitespace/tab), "start,end,label" (CSV) or "start label" rows
 * (ends taken from the next start). Header lines and comments are skipped.
 */
export function delimitedToSegments(text: string): LabeledSegment[] {
  const lab = parseLab(text);
  if (lab.length) return lab;
  const starts: Array<{ start: number; end: number | null; label: string }> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('%')) continue;
    const sep = line.includes('\t') ? '\t' : line.includes(',') ? ',' : line.includes(';') ? ';' : ' ';
    const parts = (sep === ' ' ? line.split(/\s+/) : splitCsvLine(line, sep)).filter((p) => p !== '');
    if (parts.length < 2) continue;
    const start = Number(parts[0]);
    if (!Number.isFinite(start)) continue;
    const second = Number(parts[1]);
    if (parts.length >= 3 && Number.isFinite(second)) starts.push({ start, end: second, label: parts.slice(2).join(' ') });
    else starts.push({ start, end: null, label: parts.slice(1).join(' ') });
  }
  return closeSegments(starts);
}

/** Read a chord annotation file by extension. Throws a descriptive error when nothing usable is found. */
export function parseChordAnnotation(fileName: string, text: string): LabeledSegment[] {
  const ext = (/\.([a-z0-9]+)$/i.exec(fileName)?.[1] ?? '').toLowerCase();
  let segs: LabeledSegment[];
  if (ext === 'jams' || ext === 'json') {
    const j = parseJamsChords(text);
    if (!j.chords.length) throw new Error(`${fileName}: no "chord" annotation (namespaces: ${j.namespaces.join(', ')})`);
    segs = j.chords[0].segments;
  } else if (ext === 'arff' || /^\s*(%.*\n\s*)*@relation/i.test(text)) {
    segs = arffToSegments(parseArff(text), fileName);
  } else {
    segs = delimitedToSegments(text);
  }
  if (!segs.length) {
    const head = text.split(/\r?\n/).slice(0, 5).join(' / ');
    throw new Error(`${fileName}: no chord segments found. First lines: ${head.slice(0, 300)}`);
  }
  return segs;
}

// ---------------------------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------------------------

/** Segments -> MIREX .lab text ("start\tend\tlabel", seconds with 3 decimals). */
export function segmentsToLab(segs: readonly LabeledSegment[]): string {
  return segs.map((s) => `${s.start.toFixed(3)}\t${s.end.toFixed(3)}\t${s.label}`).join('\n') + '\n';
}

/** Map every label to the game vocabulary (harteToVocab); unmappable labels become "X" (excluded by wcsr). */
export function segmentsToVocab(segs: readonly LabeledSegment[]): LabeledSegment[] {
  return segs.map((s) => ({ ...s, label: harteToVocab(s.label) ?? 'X' }));
}

export interface LabelAudit {
  /** Seconds of reference time per label class. */
  total: number;
  noChord: number;
  /** Labels the MIREX majmin metric excludes (dim, aug, sus, hdim, X, unparseable). */
  excludedMajmin: number;
  /** Labels harteToVocab cannot map at all (X / garbage). */
  unparseable: number;
  /** Up to 10 distinct unparseable labels (for error messages). */
  unparseableExamples: string[];
}

/** Summarise a reference: how much of it the metrics can actually score. */
export function auditLabels(
  segs: readonly LabeledSegment[],
  parse: (label: string) => { root: number; triad: string | null } | null,
): LabelAudit {
  const audit: LabelAudit = { total: 0, noChord: 0, excludedMajmin: 0, unparseable: 0, unparseableExamples: [] };
  for (const s of segs) {
    const d = s.end - s.start;
    audit.total += d;
    const p = parse(s.label);
    if (p && p.root < 0) audit.noChord += d;
    else if (!p || !p.triad) audit.excludedMajmin += d;
    if (harteToVocab(s.label) === null) {
      audit.unparseable += d;
      if (audit.unparseableExamples.length < 10 && !audit.unparseableExamples.includes(s.label)) audit.unparseableExamples.push(s.label);
    }
  }
  return audit;
}
