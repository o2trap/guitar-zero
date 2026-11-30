/**
 * Compact per-song analyser features for offline tuning (BENCH_DUMP_FEATURES=1). Pure (no Node APIs).
 *
 * The whole dump is one JSON document, gzipped and base64-encoded into the CI log between
 *   =====GZ-FEATURES-BEGIN <dataset>=====  and  =====GZ-FEATURES-END=====
 * (lines wrapped at 4000 chars), because Actions artifacts may not be reachable from where the
 * tuning happens; `scripts/benchmark/extract-features.mjs <log> <out.json>` decodes it.
 *
 * Quantisation (documented again in the JSON header's `encoding`):
 *   chroma  per frame f: tMax[f] = max of the 12 treble bins; treble[f*12+k] = round(v / tMax[f] * 255)
 *           (0..255; all 0 when tMax is 0). Same for bass with bMax.
 *   logLik  per frame f: llMax[f] = max over the vocabulary; ll[f*V+v] = round((logLik - llMax[f]) / LL_STEP),
 *           clamped to >= -32767 (int16). Viterbi only needs within-frame differences; llMax restores the rest.
 *   times   seconds, 3 decimals. labels: indices into `vocab` (-1 = not in vocab).
 */
import type { LabeledSegment } from '../../src/analysis/evalMetrics';

export const FEATURES_FORMAT = 'guitar-zero-bench-features/1';
export const LL_STEP = 0.05;
export const BEGIN_MARKER = (dataset: string) => `=====GZ-FEATURES-BEGIN ${dataset}=====`;
export const END_MARKER = '=====GZ-FEATURES-END=====';

export const FEATURE_ENCODING = {
  times: 'seconds, rounded to 3 decimals; frames are [bounds[f], bounds[f+1]), the decoder frames (beats, or 0.25 s steps without a usable beat grid)',
  chroma: 'per frame f: tMax[f] = max treble bin; treble[f*12+k] = round(v / tMax[f] * 255) (0..255). Same for bass/bMax. Bins C=0..B=11, as aggregated per frame before the model normalises them',
  logLik: `per frame f: llMax[f] = max over vocab; ll[f*V+v] = round((logLik - llMax[f]) / llStep), llStep = ${LL_STEP}, clamped to -32767; emission log-likelihoods WITHOUT the key prior (silent frames: 0 for N, -50 for chords)`,
  labels: 'decoded: per-frame Viterbi label (with key prior, before short chords are absorbed) as an index into vocab (-1 = other); chords: the final chart [start, end, label]',
  refs: 'reference chord segments [start, end, label] (Harte syntax as in the dataset)',
} as const;

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const sig4 = (x: number) => (x === 0 || !Number.isFinite(x) ? 0 : Number(x.toPrecision(4)));

export interface FeatureInput {
  id: string;
  meta?: Record<string, string | number>;
  duration: number;
  beat: { bpm: number; beats: number[]; confidence: number };
  scores: {
    frames: Array<{ start: number; end: number }>;
    vocab: string[];
    logLik: Float32Array;
    key: { tonic: number; minor: boolean; strength: number } | null;
    features?: { treble: Float32Array; bass: Float32Array; rms: Float32Array; silent: Uint8Array; salience: Float32Array; labels: string[] };
  };
  chords: Array<{ time: number; duration: number; chord: string }>;
  references: Record<string, LabeledSegment[]>;
  wcsr?: { root: number; majmin: number; sevenths: number };
}

export interface CompactSong {
  id: string;
  meta?: Record<string, string | number>;
  duration: number;
  bpm: number;
  beatConfidence: number;
  beats: number[];
  bounds: number[];
  key: { tonic: number; minor: boolean; strength: number } | null;
  silent: number[];
  salience: number[];
  rms: number[];
  tMax: number[];
  treble: number[];
  bMax: number[];
  bass: number[];
  llMax: number[];
  ll: number[];
  decoded: number[];
  chords: Array<[number, number, string]>;
  refs: Record<string, Array<[number, number, string]>>;
  wcsr?: { root: number; majmin: number; sevenths: number };
  /** Vocabulary, only when it differs from the document's. */
  vocab?: string[];
}

/** Quantise one 12-bin-per-frame matrix to per-frame max + 0..255 shape. */
export function quantizeChroma(m: Float32Array, frames: number): { max: number[]; q: number[] } {
  const max: number[] = [];
  const q: number[] = new Array(frames * 12).fill(0);
  for (let f = 0; f < frames; f++) {
    let mx = 0;
    for (let k = 0; k < 12; k++) mx = Math.max(mx, m[f * 12 + k] || 0);
    max.push(sig4(mx));
    if (mx > 0) for (let k = 0; k < 12; k++) q[f * 12 + k] = Math.round(((m[f * 12 + k] || 0) / mx) * 255);
  }
  return { max, q };
}

/** Quantise frames x V log-likelihoods to per-frame max + int16 steps below it. */
export function quantizeLogLik(ll: Float32Array, frames: number, v: number, step = LL_STEP): { max: number[]; q: number[] } {
  const max: number[] = [];
  const q: number[] = new Array(frames * v);
  for (let f = 0; f < frames; f++) {
    let mx = -Infinity;
    for (let j = 0; j < v; j++) mx = Math.max(mx, ll[f * v + j]);
    if (!Number.isFinite(mx)) mx = 0;
    max.push(Math.round(mx * 1000) / 1000);
    for (let j = 0; j < v; j++) {
      const d = ll[f * v + j] - mx;
      q[f * v + j] = Number.isFinite(d) ? Math.max(-32767, Math.round(d / step)) : -32767;
    }
  }
  return { max, q };
}

const segs = (s: readonly LabeledSegment[]): Array<[number, number, string]> => s.map((x) => [r3(x.start), r3(x.end), x.label]);

export function compactSong(input: FeatureInput, docVocab?: readonly string[]): CompactSong {
  const { scores } = input;
  const n = scores.frames.length;
  const V = scores.vocab.length;
  const feat = scores.features;
  if (!feat) throw new Error(`${input.id}: analyser returned no features (needs includeScores + includeFeatures)`);
  const t = quantizeChroma(feat.treble, n);
  const b = quantizeChroma(feat.bass, n);
  const l = quantizeLogLik(scores.logLik, n, V);
  const index = new Map(scores.vocab.map((v, i) => [v, i]));
  const sameVocab = !!docVocab && docVocab.length === V && docVocab.every((v, i) => v === scores.vocab[i]);
  return {
    id: input.id,
    ...(input.meta ? { meta: input.meta } : {}),
    duration: r3(input.duration),
    bpm: Math.round(input.beat.bpm * 100) / 100,
    beatConfidence: Math.round(input.beat.confidence * 1000) / 1000,
    beats: input.beat.beats.map(r3),
    bounds: n ? [...scores.frames.map((f) => r3(f.start)), r3(scores.frames[n - 1].end)] : [],
    key: scores.key ? { tonic: scores.key.tonic, minor: scores.key.minor, strength: Math.round(scores.key.strength * 1000) / 1000 } : null,
    silent: Array.from(feat.silent),
    salience: Array.from(feat.salience, (x) => Math.round(x * 100) / 100),
    rms: Array.from(feat.rms, sig4),
    tMax: t.max,
    treble: t.q,
    bMax: b.max,
    bass: b.q,
    llMax: l.max,
    ll: l.q,
    decoded: feat.labels.map((x) => index.get(x) ?? -1),
    chords: input.chords.map((c) => [r3(c.time), r3(c.time + c.duration), c.chord]),
    refs: Object.fromEntries(Object.entries(input.references).map(([k, v]) => [k, segs(v)])),
    ...(input.wcsr ? { wcsr: { root: r3(input.wcsr.root), majmin: r3(input.wcsr.majmin), sevenths: r3(input.wcsr.sevenths) } } : {}),
    ...(sameVocab ? {} : { vocab: scores.vocab }),
  };
}

/** "00_BN1-129-Eb_comp" -> { player: "00", style: "BN", progression: 1, tempo: 129, key: "Eb", mode: "comp" }. */
export function parseGuitarSetId(id: string): Record<string, string | number> | undefined {
  const m = /^(\d{2})_([A-Za-z]+)(\d+)-(\d+)-([A-G][#b]?)_(comp|solo)$/.exec(id);
  if (!m) return undefined;
  return { player: m[1], style: m[2], progression: Number(m[3]), tempo: Number(m[4]), key: m[5], mode: m[6] };
}

/** Wrap a long string into lines of at most `width` characters. */
export function wrapLines(s: string, width = 4000): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += width) out.push(s.slice(i, i + width));
  return out;
}

/** GitHub Actions log line prefix: "2026-11-30T22:10:01.1234567Z ". */
const TIMESTAMP_RE = /^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;

/** Find every BEGIN/END block in a log (timestamps stripped) and return its base64 payload. */
export function extractFeatureBlocks(log: string): Array<{ dataset: string; base64: string }> {
  const out: Array<{ dataset: string; base64: string }> = [];
  let cur: { dataset: string; parts: string[] } | null = null;
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.replace(TIMESTAMP_RE, '').trim();
    const begin = /^=====GZ-FEATURES-BEGIN (\S+)=====$/.exec(line);
    if (begin) {
      cur = { dataset: begin[1], parts: [] };
      continue;
    }
    if (line === END_MARKER) {
      if (cur) out.push({ dataset: cur.dataset, base64: cur.parts.join('') });
      cur = null;
      continue;
    }
    if (cur && /^[A-Za-z0-9+/=]+$/.test(line)) cur.parts.push(line);
  }
  return out;
}
