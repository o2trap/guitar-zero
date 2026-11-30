/**
 * Automatic re-analysis when the chord engine improves (`ANALYSIS_VERSION` bump) — the pure rules.
 *
 * - Which stored songs are outdated, and how each kind can be upgraded:
 *   `file` (audio stored → background queue), `chart-only` (audio not stored → re-pick the file),
 *   `youtube` (no audio ever stored → rescan the video).
 * - Failure bookkeeping: back-off between attempts and a cap per analysis version, so a song
 *   the analyser can't handle never loops. A failure never touches the stored chart.
 * - What changed after a re-analysis, for the UI: "(old chart)" on best scores set before the
 *   playable chart was replaced, and "New automatic chords available — Review" for edited charts.
 *
 * The per-song bookkeeping lives next to the settings (`ReanalysisMeta`, one key in the settings
 * store), not in `SongRecord`, so the shared song type is unchanged.
 */
import { mergeSame, sameChords, toTrack } from '../chart/track';
import type { BestScore, Chart, ChordEvent, SongRecord } from '../types';
import { needsReanalysis } from './migrate';

export type UpgradeKind = 'file' | 'chart-only' | 'youtube';

/** How a song can be brought up to `version`, or null when it already is. */
export function upgradeKind(rec: SongRecord, version: number): UpgradeKind | null {
  if (!rec.chart || !needsReanalysis(rec.chart, version)) return null;
  if (rec.source === 'youtube') return 'youtube';
  return rec.audio ? 'file' : 'chart-only';
}

export interface ReanalysisEntry {
  /** The analysis version the failure counters below are for (a new version starts afresh). */
  failVersion?: number;
  /** Failed attempts for `failVersion`. */
  attempts?: number;
  /** Don't retry automatically before this time (ms since epoch). */
  retryAt?: number;
  lastError?: string;
  /** A re-analysis replaced the playable chords at this time: best scores set before it were set on the old chart. */
  chartReplacedAt?: number;
  /** An edited chart got fresh automatic chords the player hasn't looked at yet. */
  reviewPending?: boolean;
}

export type ReanalysisMeta = Record<string, ReanalysisEntry>;

/** Automatic tries per song per analysis version (a user-started run always gets one more go). */
export const MAX_ATTEMPTS = 4;
/** Wait after the 1st, 2nd, 3rd failure (ms). After `MAX_ATTEMPTS` failures the queue stops trying for this version. */
export const BACKOFF_MS: readonly number[] = [2 * 60_000, 15 * 60_000, 2 * 3_600_000];

function backoffFor(attempts: number): number {
  return BACKOFF_MS[Math.min(BACKOFF_MS.length - 1, Math.max(0, attempts - 1))];
}

/** Failed attempts that count for `version` (counters for older versions are ignored). */
export function attemptsFor(entry: ReanalysisEntry | undefined, version: number): number {
  return entry && entry.failVersion === version ? (entry.attempts ?? 0) : 0;
}

export type RetryState = { kind: 'ready' } | { kind: 'backoff'; retryAt: number } | { kind: 'exhausted' };

export function retryState(entry: ReanalysisEntry | undefined, version: number, now: number): RetryState {
  const attempts = attemptsFor(entry, version);
  if (attempts === 0) return { kind: 'ready' };
  if (attempts >= MAX_ATTEMPTS) return { kind: 'exhausted' };
  const retryAt = entry?.retryAt ?? 0;
  return retryAt > now ? { kind: 'backoff', retryAt } : { kind: 'ready' };
}

export function recordFailure(entry: ReanalysisEntry | undefined, version: number, now: number, error: string): ReanalysisEntry {
  const attempts = attemptsFor(entry, version) + 1;
  return { ...entry, failVersion: version, attempts, retryAt: now + backoffFor(attempts), lastError: error.slice(0, 200) };
}

/** Forget failures (after a success, or when the player asks to re-analyse everything). */
export function clearFailures(entry: ReanalysisEntry | undefined): ReanalysisEntry | undefined {
  if (!entry) return undefined;
  const next: ReanalysisEntry = { ...entry };
  delete next.failVersion;
  delete next.attempts;
  delete next.retryAt;
  delete next.lastError;
  return Object.keys(next).length ? next : undefined;
}

/** Can the background queue pick this song up now? */
export function autoEligible(rec: SongRecord, entry: ReanalysisEntry | undefined, version: number, now: number): boolean {
  return upgradeKind(rec, version) === 'file' && retryState(entry, version, now).kind === 'ready';
}

/** What a stored re-analysis did to the song. */
export type ReanalysisOutcome =
  /** Not edited; the playable chords changed (levels rebuilt from the new chords). */
  | 'replaced'
  /** Not edited; the new engine found the same chords (only the version moved). */
  | 'same'
  /** Edited by the player: their chords stay, only the automatic chords (and version) were refreshed. */
  | 'auto-only';

function track(chords: ChordEvent[], duration: number): ChordEvent[] {
  return mergeSame(toTrack(chords, duration));
}

function sameTrack(a: ChordEvent[] | undefined, b: ChordEvent[], duration: number): boolean {
  return !!a && sameChords(track(a, duration), track(b, duration));
}

/** Classify `before` → `after` (as produced by `applyReanalysis`). */
export function classifyOutcome(before: Chart, after: Chart): ReanalysisOutcome {
  if (before.edited) return 'auto-only';
  return sameTrack(before.chords, after.chords, after.duration || before.duration) ? 'same' : 'replaced';
}

/** The meta entry after a successful re-analysis with `outcome`. */
export function entryAfterSuccess(entry: ReanalysisEntry | undefined, before: Chart, after: Chart, outcome: ReanalysisOutcome, now: number): ReanalysisEntry | undefined {
  const next: ReanalysisEntry = { ...clearFailures(entry) };
  if (outcome === 'replaced') {
    next.chartReplacedAt = now;
    delete next.reviewPending; // the chart isn't edited: nothing to review
  } else if (outcome === 'auto-only') {
    // Only worth a "Review" if the automatic chords really changed.
    const prevAuto = before.autoChords;
    if (!sameTrack(prevAuto, after.autoChords ?? [], before.duration)) next.reviewPending = true;
  }
  return Object.keys(next).length ? next : undefined;
}

/** Was this best score set on a chart a re-analysis has since replaced? (Scores are kept; the UI marks them.) */
export function isOldChartBest(best: BestScore | undefined, entry: ReanalysisEntry | undefined): boolean {
  return !!best && !!entry?.chartReplacedAt && best.at < entry.chartReplacedAt;
}

/** Drop malformed entries (whatever is stored comes back through here). */
export function sanitizeMeta(raw: unknown): ReanalysisMeta {
  const out: ReanalysisMeta = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const e = v as Record<string, unknown>;
    const entry: ReanalysisEntry = {};
    const fv = num(e.failVersion);
    const at = num(e.attempts);
    const ra = num(e.retryAt);
    const cr = num(e.chartReplacedAt);
    if (fv !== undefined && at !== undefined && at > 0) {
      entry.failVersion = fv;
      entry.attempts = Math.min(MAX_ATTEMPTS, Math.floor(at));
      if (ra !== undefined) entry.retryAt = ra;
      if (typeof e.lastError === 'string') entry.lastError = e.lastError.slice(0, 200);
    }
    if (cr !== undefined) entry.chartReplacedAt = cr;
    if (e.reviewPending === true) entry.reviewPending = true;
    if (Object.keys(entry).length) out[id] = entry;
  }
  return out;
}

/** Default analysis cost (seconds of work per second of audio) until the queue has measured one. */
export const DEFAULT_SECONDS_PER_AUDIO_SECOND = 0.25;
/** Fixed cost per song (decode, worker + WASM start-up), seconds. */
export const PER_SONG_OVERHEAD_S = 3;

/** Rough time to re-analyse these songs one after another. */
export function estimateSeconds(songs: readonly Pick<SongRecord, 'chart'>[], secondsPerAudioSecond = DEFAULT_SECONDS_PER_AUDIO_SECOND): number {
  return songs.reduce((t, s) => t + PER_SONG_OVERHEAD_S + Math.max(0, s.chart?.duration || 0) * secondsPerAudioSecond, 0);
}

export function formatEstimate(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  const m = Math.round(seconds / 60);
  return m < 60 ? `about ${m} min` : `about ${Math.round((m / 60) * 10) / 10} h`;
}
