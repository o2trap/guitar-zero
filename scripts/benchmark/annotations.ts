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
  /** Number of @DATA lines read, and the first few verbatim (for error messages and logs). */
  dataLineCount: number;
  firstDataLines: string[];
}

/**
 * Split one ARFF/CSV line on a separator, honouring '...' and "..." quoting, backslash escapes and
 * doubled quotes ('it''s'). `sep` may be a character or "whitespace". Fields are trimmed.
 */
export function splitCsvLine(line: string, sep: string = ','): string[] {
  const isSep = sep === 'whitespace' ? (ch: string) => ch === ' ' || ch === '\t' : (ch: string) => ch === sep;
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && i + 1 < line.length) cur += line[++i];
      else if (ch === quote && line[i + 1] === quote) cur += line[++i];
      else if (ch === quote) quote = null;
      else cur += ch;
    } else if ((ch === "'" || ch === '"') && !cur.trim()) {
      quote = ch;
      quoted = true;
      cur = '';
    } else if (isSep(ch)) {
      if (sep !== 'whitespace' || cur || quoted) out.push(quoted ? cur : cur.trim());
      cur = '';
      quoted = false;
    } else cur += ch;
  }
  if (sep !== 'whitespace' || cur || quoted) out.push(quoted ? cur : cur.trim());
  return out;
}

/** Drop a trailing "% comment" that is outside quotes. */
function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '%') return line.slice(0, i).trim();
  }
  return line;
}

/** One @DATA line -> fields: dense (comma, else tab / semicolon / whitespace separated) or sparse "{i v, j w}". */
export function parseArffDataLine(line: string, nAttributes: number): string[] {
  if (line.startsWith('{') && line.endsWith('}')) {
    const row = new Array<string>(nAttributes).fill('0');
    for (const pair of splitCsvLine(line.slice(1, -1))) {
      const m = /^(\d+)\s+([\s\S]*)$/.exec(pair);
      if (m && Number(m[1]) < nAttributes) row[Number(m[1])] = splitCsvLine(m[2], 'whitespace').join(' ');
    }
    return row;
  }
  let fields = splitCsvLine(line, ',');
  if (fields.length < nAttributes) {
    for (const sep of ['\t', ';', 'whitespace']) {
      const alt = splitCsvLine(line, sep);
      if (alt.length > fields.length) fields = alt;
      if (fields.length >= nAttributes) break;
    }
  }
  return fields;
}

const KEYWORD_RE = /^@(relation|attribute|data)\b\s*([\s\S]*)$/i;

export function parseArff(text: string): Arff {
  const attributes: ArffAttribute[] = [];
  const rows: string[][] = [];
  const firstDataLines: string[] = [];
  let dataLineCount = 0;
  let relation = '';
  let inData = false;
  let sawDataKeyword = false;
  /** Non-keyword lines seen before any @DATA line (some writers omit @DATA entirely). */
  const orphans: string[] = [];
  const addData = (line: string) => {
    const body = stripComment(line);
    if (!body) return;
    dataLineCount++;
    if (firstDataLines.length < 5) firstDataLines.push(line);
    rows.push(parseArffDataLine(body, attributes.length));
  };
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('%')) continue;
    if (inData) {
      addData(line);
      continue;
    }
    const kw = KEYWORD_RE.exec(line);
    if (!kw) {
      if (attributes.length) orphans.push(line);
      continue;
    }
    const word = kw[1].toLowerCase();
    const rest = kw[2].trim();
    if (word === 'relation') relation = rest.replace(/^['"]|['"]$/g, '');
    else if (word === 'attribute') {
      const m = /^(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|(\S+))\s+([\s\S]*)$/.exec(rest);
      if (!m) throw new Error(`ARFF: cannot read attribute line "${line}"`);
      const name = m[1] ?? m[2] ?? m[3];
      const typeText = m[4].trim();
      attributes.push({ name, type: typeText.startsWith('{') ? 'nominal' : typeText.split(/\s+/)[0].toLowerCase() });
    } else {
      inData = true;
      sawDataKeyword = word === 'data';
      if (rest) addData(rest);
    }
  }
  if (!attributes.length) throw new Error('ARFF: no @attribute lines (is this an ARFF file?)');
  // No @DATA marker: treat the rows that followed the attributes as data.
  if (!sawDataKeyword && !rows.length) for (const line of orphans) addData(line);
  return { relation, attributes, rows, dataLineCount, firstDataLines };
}

/** The first `n` @DATA lines of an ARFF text, verbatim (for logs; works even if parsing fails). */
export function arffDataPreview(text: string, n = 5): string[] {
  const out = arffDataPreviewStrict(text, n);
  if (out.length) return out;
  // No @DATA marker: show the first non-header lines instead.
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l && !KEYWORD_RE.test(l))
    .slice(0, n);
}

function arffDataPreviewStrict(text: string, n: number): string[] {
  const out: string[] = [];
  let inData = false;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!inData) {
      const kw = KEYWORD_RE.exec(line);
      if (kw && kw[1].toLowerCase() === 'data') {
        inData = true;
        if (kw[2].trim()) out.push(kw[2].trim());
      }
    } else if (line && !line.startsWith('%')) out.push(line);
    if (out.length >= n) break;
  }
  return out;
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

export interface ArffChordColumns {
  start: number;
  /** -1 when absent. */
  end: number;
  dur: number;
  /** Single chord-label column, or -1 when root + type columns are used. */
  label: number;
  root: number;
  type: number;
}

const START_RE = /start|onset|time|begin/i;
const NOT_START_RE = /end|offset|stop|dur|length/i;

/**
 * Columns holding chord labels and their times. With `requireChord`, only attributes whose NAME
 * contains "chord" count as labels (header-driven detection in files that also hold beats, onsets
 * or segments); without it, label/value/name/symbol or the first string column are accepted too.
 * Returns null when no label column is found.
 */
export function findArffChordColumns(arff: Arff, requireChord = false): ArffChordColumns | null {
  const a = arff.attributes;
  const idx = (pred: (x: ArffAttribute, i: number) => boolean) => a.findIndex(pred);
  const chordIdx = a.map((x, i) => (/chord/i.test(x.name) ? i : -1)).filter((i) => i >= 0);
  let label = -1;
  let root = -1;
  let type = -1;
  if (chordIdx.length) {
    root = chordIdx.find((i) => /root/i.test(a[i].name)) ?? -1;
    type = chordIdx.find((i) => /type|quality|kind|shorthand/i.test(a[i].name)) ?? -1;
    if (root < 0 || type < 0) {
      root = type = -1;
      label = chordIdx.find((i) => !isNumericType(a[i].type) && !/time|start|onset|end|dur|length|conf/i.test(a[i].name)) ?? chordIdx[0];
    }
  } else if (requireChord) return null;
  else {
    root = findAttr(a, /root/i, false);
    type = findAttr(a, /type|quality|kind|shorthand/i, false);
    if (root < 0 || type < 0) {
      root = type = -1;
      label = findAttr(a, /label|value|name|symbol/i, false);
      if (label < 0) label = idx((x) => !isNumericType(x.type));
      if (label < 0) return null;
    }
  }
  const used = new Set([label, root, type]);
  const numeric = (x: ArffAttribute, i: number) => isNumericType(x.type) && !used.has(i);
  let start = idx((x, i) => numeric(x, i) && START_RE.test(x.name) && !NOT_START_RE.test(x.name));
  if (start < 0) start = idx((x, i) => numeric(x, i) && /position|^sec/i.test(x.name) && !NOT_START_RE.test(x.name));
  if (start < 0) start = idx((x, i) => numeric(x, i) && !NOT_START_RE.test(x.name));
  if (start < 0) return null;
  const end = idx((x, i) => numeric(x, i) && i !== start && /end|offset|stop/i.test(x.name));
  const dur = idx((x, i) => numeric(x, i) && i !== start && /dur|length/i.test(x.name));
  return { start, end, dur, label, root, type };
}

/** "C_maj", "C maj7", "Bb-min" -> "C:maj", "C:maj7", "Bb:min" (Harte-style separator); other text unchanged. */
export function normalizeChordLabel(raw: string): string {
  const s = raw.trim();
  const m = /^([A-Ga-g][#b♯♭]?)[\s_-]+([A-Za-z0-9()#b,]+)$/.exec(s);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)}:${m[2]}` : s;
}

/** Merge neighbouring segments with the same label (per-beat rows -> chord segments). */
export function mergeSameLabel(segs: readonly LabeledSegment[]): LabeledSegment[] {
  const out: LabeledSegment[] = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && last.label === s.label && s.start <= last.end + 1e-6) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/** One-line description of an ARFF table, for error messages. */
export function describeArff(arff: Arff, fileName = 'ARFF'): string {
  const raw = arff.firstDataLines.slice(0, 3).map((l) => JSON.stringify(l.slice(0, 160))).join(' ') || '(none)';
  return (
    `${fileName}: relation "${arff.relation}", attributes [${arff.attributes.map((x) => `${x.name}:${x.type}`).join(', ')}], ` +
    `${arff.dataLineCount} @DATA lines, first parsed row [${(arff.rows[0] ?? []).map((f) => JSON.stringify(f)).join(', ')}], first raw lines: ${raw}`
  );
}

/** The @relation / @attribute lines of an ARFF file (for logs). */
export function arffHeaderLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (/^@data/i.test(line)) break;
    if (/^@(relation|attribute)/i.test(line)) out.push(line);
  }
  return out;
}

/**
 * Chord segments from an ARFF table. Columns are found by name (see findArffChordColumns): per-row
 * start times (start/onset/time/begin), ends from an end or duration column or else from the next
 * row's start, and a chord label (or root + type). Consecutive rows with the same chord are merged,
 * so per-beat tables become chord segments.
 */
export function arffToSegments(arff: Arff, fileName = 'ARFF', requireChord = false): LabeledSegment[] {
  const c = findArffChordColumns(arff, requireChord);
  if (!c) throw new Error(`cannot find start-time and chord-label columns. ${describeArff(arff, fileName)}`);
  const starts: Array<{ start: number; end: number | null; label: string }> = [];
  let badTime = 0;
  let noLabel = 0;
  for (const r of arff.rows) {
    const start = Number(r[c.start]);
    if (r[c.start] === undefined || r[c.start] === '' || !Number.isFinite(start)) {
      badTime++;
      continue;
    }
    let end: number | null = null;
    if (c.end >= 0) end = Number(r[c.end]);
    else if (c.dur >= 0) end = start + Number(r[c.dur]);
    if (end !== null && !Number.isFinite(end)) end = null;
    const label = c.label >= 0 ? r[c.label] : r[c.root] === undefined ? undefined : `${r[c.root]}:${r[c.type]}`;
    if (label === undefined || label === '?' || label === '') {
      noLabel++;
      continue;
    }
    starts.push({ start, end, label: normalizeChordLabel(label) || 'X' });
  }
  if (!starts.length) {
    const n = (i: number) => (i >= 0 ? `"${arff.attributes[i].name}"(#${i})` : '-');
    throw new Error(
      `no usable rows (${badTime} without a numeric time in ${n(c.start)}, ${noLabel} without a label in ${c.label >= 0 ? n(c.label) : `${n(c.root)}+${n(c.type)}`}). ${describeArff(arff, fileName)}`,
    );
  }
  return mergeSameLabel(closeSegments(starts));
}

export interface ArffChordSource {
  segments: LabeledSegment[];
  /** File the chords came from. */
  file: string;
  /** Names of the chosen columns. */
  columns: string;
}

/**
 * Header-driven: among a track's annotation files (e.g. AAM's beatinfo / onsets / segments ARFFs),
 * use the first whose header has an attribute named like "chord". Throws, with every file's
 * header, when none does.
 */
export function chordsFromAnnotationFiles(files: ReadonlyArray<{ name: string; text: string }>, trackId = 'track'): ArffChordSource {
  const headers: string[] = [];
  for (const f of files) {
    if (/\.arff$/i.test(f.name) || /^\s*(%.*\n\s*)*@relation/i.test(f.text)) {
      const arff = parseArff(f.text);
      const c = findArffChordColumns(arff, true);
      if (c) {
        const n = (i: number) => (i >= 0 ? arff.attributes[i].name : '-');
        const columns = c.label >= 0 ? `time=${n(c.start)} end=${n(c.end)} dur=${n(c.dur)} chord=${n(c.label)}` : `time=${n(c.start)} end=${n(c.end)} dur=${n(c.dur)} root=${n(c.root)} type=${n(c.type)}`;
        return { segments: arffToSegments(arff, f.name, true), file: f.name, columns };
      }
      headers.push(`${f.name}: ${arffHeaderLines(f.text).join(' | ')}`);
    } else if (/chord/i.test(f.name)) {
      return { segments: parseChordAnnotation(f.name, f.text), file: f.name, columns: '(text)' };
    } else headers.push(`${f.name}: (not ARFF) ${f.text.split(/\r?\n/).slice(0, 3).join(' / ').slice(0, 200)}`);
  }
  throw new Error(`${trackId}: no annotation file has a chord attribute. Headers:\n  ${headers.join('\n  ') || '(no annotation files)'}`);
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
