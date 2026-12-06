/**
 * Benchmark aggregation + reporting (pure): per-dataset WCSR, "songs accurate" percentages,
 * worst songs, the optional BENCH_MIN_MAJMIN gate and the Markdown written to the job summary.
 */
import type { Wcsr } from '../../src/analysis/evalMetrics';

export const THRESHOLDS = [0.8, 0.7, 0.5] as const;
type Metric = 'root' | 'majmin' | 'sevenths';
const METRICS: Metric[] = ['root', 'majmin', 'sevenths'];

export interface SongResult {
  id: string;
  /** Audio duration in seconds (0 when it failed before decoding). */
  duration: number;
  /** WCSR against the primary reference (original labels; MIREX exclusion rules). */
  wcsr?: Wcsr;
  /** WCSR against the primary reference reduced to the game vocabulary (dim -> m, sus -> major...). */
  wcsrVocab?: Wcsr;
  /** WCSR against secondary references, e.g. GuitarSet lead-sheet chords. */
  extra?: Record<string, Wcsr>;
  analysisMs?: number;
  nEst?: number;
  nRef?: number;
  warnings?: string[];
  error?: string;
}

export interface ThresholdCount {
  threshold: number;
  count: number;
  /** Fraction of evaluable songs (0..1). */
  fraction: number;
}

export interface DatasetSummary {
  songs: number;
  evaluated: number;
  errors: number;
  /** Songs with no majmin-evaluable reference time (all N/X/excluded) — left out of song statistics. */
  notEvaluable: number;
  audioSeconds: number;
  /** Duration-weighted WCSR (MIREX style: total correct time / total evaluated time). */
  weighted: Record<Metric, number>;
  /** Mean of per-song WCSR (every song counts the same). */
  mean: Record<Metric, number>;
  medianMajmin: number;
  /** Duration-weighted majmin against the game-vocabulary reference. */
  weightedVocabMajmin: number | null;
  /** Duration-weighted majmin against each secondary reference. */
  extraWeightedMajmin: Record<string, number>;
  atLeast: ThresholdCount[];
  worst: SongResult[];
  analysisMs: number;
  /** Analysis milliseconds per minute of audio (single-thread cost). */
  msPerAudioMinute: number;
}

const evaluable = (r: SongResult) => !!r.wcsr && r.wcsr.totals.majmin > 0;

function weightedOf(rs: readonly SongResult[], pick: (r: SongResult) => Wcsr | undefined, k: Metric): number {
  let hit = 0;
  let tot = 0;
  for (const r of rs) {
    const w = pick(r);
    if (!w) continue;
    hit += w[k] * w.totals[k];
    tot += w.totals[k];
  }
  return tot > 0 ? hit / tot : 0;
}

export function summarize(results: readonly SongResult[], thresholds: readonly number[] = THRESHOLDS, worstCount = 10): DatasetSummary {
  const ok = results.filter((r) => !r.error && r.wcsr);
  const ev = ok.filter(evaluable);
  const weighted = Object.fromEntries(METRICS.map((k) => [k, weightedOf(ok, (r) => r.wcsr, k)])) as Record<Metric, number>;
  const mean = Object.fromEntries(
    METRICS.map((k) => {
      const xs = ok.filter((r) => r.wcsr!.totals[k] > 0).map((r) => r.wcsr![k]);
      return [k, xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0];
    }),
  ) as Record<Metric, number>;
  const mm = ev.map((r) => r.wcsr!.majmin).sort((a, b) => a - b);
  const medianMajmin = mm.length ? (mm.length % 2 ? mm[(mm.length - 1) / 2] : (mm[mm.length / 2 - 1] + mm[mm.length / 2]) / 2) : 0;
  const extraNames = [...new Set(ok.flatMap((r) => Object.keys(r.extra ?? {})))];
  const analysisMs = ok.reduce((s, r) => s + (r.analysisMs ?? 0), 0);
  const audioSeconds = ok.reduce((s, r) => s + r.duration, 0);
  // Small epsilon so 0.8 exactly (e.g. 8 s of 10 s at a 10 ms grid) counts as >= 80 %.
  const atLeast = thresholds.map((t) => {
    const count = ev.filter((r) => r.wcsr!.majmin >= t - 1e-9).length;
    return { threshold: t, count, fraction: ev.length ? count / ev.length : 0 };
  });
  return {
    songs: results.length,
    evaluated: ev.length,
    errors: results.filter((r) => r.error).length,
    notEvaluable: ok.length - ev.length,
    audioSeconds,
    weighted,
    mean,
    medianMajmin,
    weightedVocabMajmin: ok.some((r) => r.wcsrVocab) ? weightedOf(ok, (r) => r.wcsrVocab, 'majmin') : null,
    extraWeightedMajmin: Object.fromEntries(extraNames.map((n) => [n, weightedOf(ok, (r) => r.extra?.[n], 'majmin')])),
    atLeast,
    worst: [...ev].sort((a, b) => a.wcsr!.majmin - b.wcsr!.majmin || a.id.localeCompare(b.id)).slice(0, worstCount),
    analysisMs,
    msPerAudioMinute: audioSeconds > 0 ? analysisMs / (audioSeconds / 60) : 0,
  };
}

/** BENCH_MIN_MAJMIN: "0.6", "60" or "60%" -> 0.6. Empty/undefined -> null. Throws on garbage. */
export function parseThreshold(raw: string | undefined | null): number | null {
  if (raw === undefined || raw === null || raw.trim() === '') return null;
  const s = raw.trim();
  const pct = s.endsWith('%');
  const v = Number(pct ? s.slice(0, -1) : s);
  if (!Number.isFinite(v) || v < 0) throw new Error(`BENCH_MIN_MAJMIN must be a number like 0.6, 60 or 60% (got "${raw}")`);
  const frac = pct || v > 1 ? v / 100 : v;
  if (frac > 1) throw new Error(`BENCH_MIN_MAJMIN must be at most 100% (got "${raw}")`);
  return frac;
}

export interface GateResult {
  /** True when no threshold is set or the duration-weighted majmin WCSR reaches it. */
  ok: boolean;
  message: string;
}

export function checkMinMajmin(summary: DatasetSummary, min: number | null): GateResult {
  if (min === null) return { ok: true, message: 'Accuracy is informative only (set BENCH_MIN_MAJMIN to gate on it).' };
  const v = summary.weighted.majmin;
  const ok = v + 1e-9 >= min;
  return {
    ok,
    message: `${ok ? 'PASS' : 'FAIL'}: duration-weighted majmin WCSR ${pct(v)} ${ok ? '>=' : '<'} BENCH_MIN_MAJMIN ${pct(min)}.`,
  };
}

export const pct = (x: number) => `${(100 * x).toFixed(1)}%`;

export function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}h${String(m).padStart(2, '0')}m` : m ? `${m}m${String(sec).padStart(2, '0')}s` : `${sec}s`;
}

const esc = (s: string) => s.replace(/\|/g, '\\|');

export interface ReportContext {
  title: string;
  /** One-line dataset description with licence + attribution. */
  datasetLine: string;
  /** e.g. "ANALYSIS_VERSION 2 (hmm engine), commit abc1234". */
  analyserLine: string;
  primaryReference: string;
  wallSeconds: number;
  downloadSeconds: number;
  jobs: number;
  gate: GateResult;
  warnings: string[];
  extraNotes?: string[];
}

export function renderMarkdown(s: DatasetSummary, results: readonly SongResult[], ctx: ReportContext): string {
  const L: string[] = [];
  L.push(`## ${ctx.title}`, '');
  L.push(
    `${s.songs} songs (${s.evaluated} scored${s.errors ? `, **${s.errors} failed**` : ''}${s.notEvaluable ? `, ${s.notEvaluable} without scorable chords` : ''}) · ` +
      `${formatDuration(s.audioSeconds)} of audio · ${ctx.analyserLine}`,
    '',
  );
  L.push('**Songs accurate** (per-song majmin WCSR, reference: ' + ctx.primaryReference + ')', '');
  L.push('| Majmin WCSR | Songs | Share |', '|---|---:|---:|');
  for (const t of s.atLeast) L.push(`| ≥ ${Math.round(t.threshold * 100)}% | ${t.count} / ${s.evaluated} | **${pct(t.fraction)}** |`);
  L.push('');
  L.push('| WCSR | root | majmin | sevenths |', '|---|---:|---:|---:|');
  L.push(`| Duration-weighted (MIREX) | ${pct(s.weighted.root)} | **${pct(s.weighted.majmin)}** | ${pct(s.weighted.sevenths)} |`);
  L.push(`| Mean per song | ${pct(s.mean.root)} | ${pct(s.mean.majmin)} | ${pct(s.mean.sevenths)} |`);
  L.push(`| Median per song | | ${pct(s.medianMajmin)} | |`);
  L.push('');
  const notes: string[] = [];
  if (s.weightedVocabMajmin !== null) notes.push(`majmin against the reference reduced to the game vocabulary (dim → m, sus → major…): ${pct(s.weightedVocabMajmin)}`);
  for (const [name, v] of Object.entries(s.extraWeightedMajmin)) notes.push(`majmin against ${name}: ${pct(v)}`);
  notes.push(...(ctx.extraNotes ?? []));
  if (notes.length) L.push(...notes.map((n) => `- ${n}`), '');
  if (s.worst.length) {
    L.push(`<details><summary>Worst ${s.worst.length} songs (majmin)</summary>`, '');
    L.push('| Song | Duration | root | majmin | sevenths | est/ref segments |', '|---|---:|---:|---:|---:|---:|');
    for (const r of s.worst) {
      const w = r.wcsr!;
      L.push(`| ${esc(r.id)} | ${formatDuration(r.duration)} | ${pct(w.root)} | ${pct(w.majmin)} | ${pct(w.sevenths)} | ${r.nEst ?? '?'}/${r.nRef ?? '?'} |`);
    }
    L.push('', '</details>', '');
  }
  const failed = results.filter((r) => r.error);
  if (failed.length) {
    L.push(`### Errors (${failed.length})`, '');
    for (const r of failed.slice(0, 20)) L.push(`- \`${esc(r.id)}\`: ${esc(r.error!.split('\n')[0])}`);
    if (failed.length > 20) L.push(`- … and ${failed.length - 20} more (see the JSON artifact)`);
    L.push('');
  }
  if (ctx.warnings.length) {
    L.push(`<details><summary>Warnings (${ctx.warnings.length})</summary>`, '');
    for (const w of ctx.warnings.slice(0, 50)) L.push(`- ${esc(w)}`);
    if (ctx.warnings.length > 50) L.push(`- … and ${ctx.warnings.length - 50} more (see the JSON artifact)`);
    L.push('', '</details>', '');
  }
  L.push(
    `Runtime: ${formatDuration(ctx.wallSeconds)} total, ${formatDuration(ctx.downloadSeconds)} preparing data, ` +
      `analysis ${(s.msPerAudioMinute / 1000).toFixed(1)} s per minute of audio (${ctx.jobs} parallel job${ctx.jobs === 1 ? '' : 's'}).`,
    '',
  );
  L.push(`Gate: ${ctx.gate.message}`, '');
  L.push(`Data: ${ctx.datasetLine}`, '');
  return L.join('\n');
}
