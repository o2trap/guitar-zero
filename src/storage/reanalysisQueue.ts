/**
 * Background re-analysis queue: brings stored file songs (audio kept on this device) up to the
 * current `ANALYSIS_VERSION`, one song at a time, in the analysis Web Worker.
 *
 * - One job at a time. `prioritize(id)` moves a queued song to the front (the focused card);
 *   `runNow(id)` is a user request (Play on an outdated song, a re-picked file): it pre-empts the
 *   running job, ignores back-off, and resolves with the outcome.
 * - `setPaused(reason, true)` (e.g. while a song is being played) stops the running job at once and
 *   puts it back at the front; nothing starts until every pause reason is lifted. A pre-empted or
 *   paused job does not count as a failed attempt.
 * - Failures leave the stored chart untouched and are recorded with back-off and a cap per analysis
 *   version (`reanalysis.ts`), so a song the analyser chokes on is never retried in a loop.
 * - Results go through `commitReanalysis` → `applyReanalysis`: user-edited charts keep their chords.
 *
 * Pure apart from the injected `deps`; `reanalysisService.ts` wires the real ones.
 */
import type { Chart, SongRecord } from '../types';
import type { CommitReanalysisResult } from './db';
import { needsReanalysis } from './migrate';
import {
  DEFAULT_SECONDS_PER_AUDIO_SECOND,
  MAX_ATTEMPTS,
  PER_SONG_OVERHEAD_S,
  attemptsFor,
  clearFailures,
  estimateSeconds,
  recordFailure,
  retryState,
  upgradeKind,
  type ReanalysisEntry,
  type ReanalysisMeta,
  type ReanalysisOutcome,
} from './reanalysis';

export interface QueueDeps {
  /** The current `ANALYSIS_VERSION`. */
  version: number;
  listSongs(): Promise<SongRecord[]>;
  getSong(id: string): Promise<SongRecord | undefined>;
  loadMeta(): Promise<ReanalysisMeta>;
  updateEntry(id: string, fn: (prev: ReanalysisEntry | undefined) => ReanalysisEntry | undefined): Promise<ReanalysisMeta>;
  mapMeta(fn: (id: string, prev: ReanalysisEntry) => ReanalysisEntry | undefined): Promise<ReanalysisMeta>;
  commit(id: string, fresh: Chart, now: number): Promise<CommitReanalysisResult | null>;
  /** Decode + analyse; `onProgress` 0..1; must reject promptly when `signal` aborts. */
  analyze(audio: Blob, onProgress: (p: number) => void, signal: AbortSignal): Promise<Chart>;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export type JobView = { state: 'queued' } | { state: 'running'; progress: number };

export interface QueueSnapshot {
  version: number;
  /** Songs queued or being re-analysed. */
  jobs: Readonly<Record<string, JobView>>;
  meta: ReanalysisMeta;
  paused: boolean;
  /** Measured analysis cost (seconds of work per second of audio), for estimates. */
  secondsPerAudioSecond: number;
}

export type RunResult =
  | { status: 'upgraded'; record: SongRecord; outcome: ReanalysisOutcome }
  | { status: 'failed'; error: string; exhausted: boolean }
  /** Already at the current version (nothing done). */
  | { status: 'current'; record: SongRecord }
  /** Deleted, or no audio to analyse. */
  | { status: 'missing' };

export type QueueEvent =
  | { type: 'upgraded'; id: string; title: string; outcome: ReanalysisOutcome; record: SongRecord }
  | { type: 'failed'; id: string; title: string; error: string; exhausted: boolean };

interface Running {
  id: string;
  abort: AbortController;
  progress: number;
  emitted: number;
  startedAt: number;
}

export interface RunNowOptions {
  /** Audio to analyse instead of the stored Blob (a re-picked file that couldn't be stored). */
  audio?: Blob;
  /** Re-analyse even if the chart is already current. */
  force?: boolean;
}

export interface ReanalysePlan {
  /** Songs with stored audio (re-analysed in the background). */
  count: number;
  seconds: number;
  /** Outdated songs that need the player: chart-only (re-pick the file) and YouTube (rescan). */
  chartOnly: number;
  youtube: number;
}

function message(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err || 'Unknown error');
}

function isAbortError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError';
}

const MAX_TIMER_MS = 2 ** 31 - 1;

export class ReanalysisQueue {
  private order: string[] = [];
  private running: Running | null = null;
  private readonly pauses = new Set<string>();
  private meta: ReanalysisMeta = {};
  private readonly titles = new Map<string, string>();
  private readonly forced = new Set<string>();
  private readonly manual = new Set<string>();
  private readonly overrides = new Map<string, Blob>();
  private readonly skippedOffer = new Set<string>();
  private readonly waiters = new Map<string, ((r: RunResult) => void)[]>();
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(e: QueueEvent) => void>();
  private timer: unknown = null;
  private rate = DEFAULT_SECONDS_PER_AUDIO_SECOND;
  private measured = false;
  private snap: QueueSnapshot;
  private refreshChain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: QueueDeps) {
    this.snap = this.buildSnapshot();
  }

  // ---- React (useSyncExternalStore) ----

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): QueueSnapshot => this.snap;

  onEvent(listener: (e: QueueEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  // ---- control ----

  /** Re-read songs + bookkeeping and queue whatever is eligible. Calls are serialised. */
  refresh(): Promise<void> {
    this.refreshChain = this.refreshChain.then(
      () => this.doRefresh(),
      () => this.doRefresh(),
    );
    return this.refreshChain;
  }

  /** Move a queued song to the front (does not interrupt the running job). */
  prioritize(id: string): void {
    const i = this.order.indexOf(id);
    if (i > 0) {
      this.order.splice(i, 1);
      this.order.unshift(id);
      this.emit();
    }
  }

  setPaused(reason: string, on: boolean): void {
    const was = this.pauses.size > 0;
    if (on) this.pauses.add(reason);
    else this.pauses.delete(reason);
    const is = this.pauses.size > 0;
    if (is && !was) this.interrupt();
    if (was !== is) this.emit();
    if (!is) this.pump();
  }

  /**
   * User-started re-analysis of one song: jumps the queue (pre-empting the running job), ignores
   * back-off. Resolves with the final outcome (not on a pause/pre-emption: the job just resumes later).
   */
  runNow(id: string, opts: RunNowOptions = {}): Promise<RunResult> {
    const p = new Promise<RunResult>((resolve) => {
      const list = this.waiters.get(id) ?? [];
      list.push(resolve);
      this.waiters.set(id, list);
    });
    this.manual.add(id);
    if (opts.force) this.forced.add(id);
    if (opts.audio) this.overrides.set(id, opts.audio);
    if (this.running?.id !== id) {
      this.interrupt(); // the pre-empted job goes back to the front…
      this.order = [id, ...this.order.filter((x) => x !== id)]; // …right behind this one
      this.emit();
      this.pump();
    }
    return p;
  }

  /** Clear every failure counter and queue all songs with stored audio (even current ones). */
  async reanalyseAll(): Promise<number> {
    this.meta = await this.deps.mapMeta((_id, e) => clearFailures(e));
    const songs = await this.deps.listSongs();
    let n = 0;
    for (const s of songs) {
      if (s.source !== 'youtube' && s.audio) {
        this.forced.add(s.id);
        n++;
      }
    }
    await this.refresh();
    return n;
  }

  async plan(): Promise<ReanalysePlan> {
    const songs = await this.deps.listSongs();
    const withAudio = songs.filter((s) => s.source !== 'youtube' && s.audio);
    let chartOnly = 0;
    let youtube = 0;
    for (const s of songs) {
      const k = upgradeKind(s, this.deps.version);
      if (k === 'chart-only') chartOnly++;
      else if (k === 'youtube') youtube++;
    }
    return { count: withAudio.length, seconds: estimateSeconds(withAudio, this.rate), chartOnly, youtube };
  }

  /**
   * Should pressing Play on this song first offer the one-time "Upgrading chords…" interstitial?
   * Only for outdated songs with stored audio that aren't backing off after a failure, once per session.
   */
  shouldOfferUpgrade(rec: SongRecord): boolean {
    if (this.skippedOffer.has(rec.id) || upgradeKind(rec, this.deps.version) !== 'file') return false;
    if (this.running?.id === rec.id || this.order.includes(rec.id)) return true;
    return retryState(this.meta[rec.id], this.deps.version, this.deps.now()).kind === 'ready';
  }

  /** "Play old chords": don't offer the interstitial for this song again this session. */
  skipOffer(id: string): void {
    this.skippedOffer.add(id);
  }

  /** The player opened the review (or dismissed it). */
  async dismissReview(id: string): Promise<void> {
    if (!this.meta[id]?.reviewPending) return;
    try {
      this.meta = await this.deps.updateEntry(id, (e) => {
        if (!e) return undefined;
        const next = { ...e };
        delete next.reviewPending;
        return Object.keys(next).length ? next : undefined;
      });
    } catch {
      /* best effort */
    }
    this.emit();
  }

  /** Stop everything (tests / teardown). */
  dispose(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
    this.pauses.add('disposed');
    this.interrupt();
    this.listeners.clear();
    this.eventListeners.clear();
  }

  // ---- internals ----

  private wanted(rec: SongRecord, now: number): boolean {
    if (rec.source === 'youtube') return false;
    if (!rec.audio && !this.overrides.has(rec.id)) return false;
    if (this.forced.has(rec.id)) return true;
    if (!needsReanalysis(rec.chart, this.deps.version)) return false;
    if (this.manual.has(rec.id)) return true;
    return retryState(this.meta[rec.id], this.deps.version, now).kind === 'ready';
  }

  private async doRefresh(): Promise<void> {
    let songs: SongRecord[];
    try {
      [songs, this.meta] = await Promise.all([this.deps.listSongs(), this.deps.loadMeta()]);
    } catch {
      return; // storage unavailable: nothing to do
    }
    const now = this.deps.now();
    const byId = new Map(songs.map((s) => [s.id, s]));
    for (const s of songs) this.titles.set(s.id, s.title);
    this.order = this.order.filter((id) => {
      const s = byId.get(id);
      return !!s && this.wanted(s, now);
    });
    for (const s of songs) {
      if (this.running?.id !== s.id && !this.order.includes(s.id) && this.wanted(s, now)) this.order.push(s.id);
    }
    this.scheduleRetry();
    this.emit();
    this.pump();
  }

  /** Wake up when the earliest back-off ends. */
  private scheduleRetry(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
    const now = this.deps.now();
    let next = Infinity;
    for (const e of Object.values(this.meta)) {
      const a = attemptsFor(e, this.deps.version);
      if (a > 0 && a < MAX_ATTEMPTS && (e.retryAt ?? 0) > now) next = Math.min(next, e.retryAt!);
    }
    if (next === Infinity) return;
    this.timer = this.deps.setTimer(
      () => {
        this.timer = null;
        void this.refresh();
      },
      Math.min(MAX_TIMER_MS, next - now + 50),
    );
  }

  /** Abort the running job and put it back at the front (not a failure). */
  private interrupt(): void {
    const run = this.running;
    if (!run) return;
    this.running = null;
    run.abort.abort();
    if (!this.order.includes(run.id)) this.order.unshift(run.id);
  }

  private pump(): void {
    if (this.running || this.pauses.size > 0 || this.order.length === 0) return;
    const id = this.order.shift()!;
    const run: Running = { id, abort: new AbortController(), progress: 0, emitted: 0, startedAt: this.deps.now() };
    this.running = run;
    this.emit();
    void this.execute(run);
  }

  private progress(run: Running, p: number): void {
    if (this.running !== run) return;
    run.progress = Math.min(1, Math.max(run.progress, p));
    if (run.progress - run.emitted >= 0.01 || run.progress === 1) {
      run.emitted = run.progress;
      this.emit();
    }
  }

  private async execute(run: Running): Promise<void> {
    const { id, abort } = run;
    const { version } = this.deps;
    let result: RunResult;
    let duration = 0;
    try {
      const rec = await this.deps.getSong(id);
      abort.signal.throwIfAborted();
      if (rec) this.titles.set(id, rec.title);
      const audio = this.overrides.get(id) ?? rec?.audio;
      if (!rec || !audio || rec.source === 'youtube') result = { status: 'missing' };
      else if (!this.forced.has(id) && !needsReanalysis(rec.chart, version)) result = { status: 'current', record: rec };
      else {
        duration = rec.chart.duration;
        const chart = await this.deps.analyze(audio, (p) => this.progress(run, p), abort.signal);
        abort.signal.throwIfAborted();
        // Guard against a loop: a chart that would still look outdated counts as a failure.
        if (!(chart?.version >= version)) throw new Error(`Analysis returned version ${String(chart?.version)}, expected ${version}`);
        const committed = await this.deps.commit(id, chart, this.deps.now());
        if (!committed) result = { status: 'missing' };
        else {
          this.meta = committed.meta;
          result = { status: 'upgraded', record: committed.record, outcome: committed.outcome };
        }
      }
    } catch (err) {
      if (abort.signal.aborted || isAbortError(err)) return; // paused / pre-empted: requeued by interrupt()
      const error = message(err);
      const now = this.deps.now();
      try {
        this.meta = await this.deps.updateEntry(id, (e) => recordFailure(e, version, now, error));
      } catch {
        this.meta = { ...this.meta, [id]: recordFailure(this.meta[id], version, now, error) };
      }
      result = { status: 'failed', error, exhausted: retryState(this.meta[id], version, now).kind === 'exhausted' };
      this.scheduleRetry();
    }
    if (result.status === 'upgraded') this.measure(run, duration);
    if (this.running === run) this.running = null;
    // Final outcome: drop a copy requeued by an interrupt that landed after the work was done.
    this.order = this.order.filter((x) => x !== id);
    this.forced.delete(id);
    this.manual.delete(id);
    this.overrides.delete(id);
    const title = this.titles.get(id) ?? '';
    if (result.status === 'upgraded') this.fire({ type: 'upgraded', id, title, outcome: result.outcome, record: result.record });
    else if (result.status === 'failed') this.fire({ type: 'failed', id, title, error: result.error, exhausted: result.exhausted });
    const waiting = this.waiters.get(id);
    this.waiters.delete(id);
    waiting?.forEach((w) => w(result));
    this.emit();
    this.pump();
  }

  private measure(run: Running, duration: number): void {
    if (!(duration > 5)) return;
    const elapsed = (this.deps.now() - run.startedAt) / 1000;
    const sample = Math.max(0.02, (elapsed - PER_SONG_OVERHEAD_S) / duration);
    this.rate = this.measured ? this.rate * 0.6 + sample * 0.4 : sample;
    this.measured = true;
  }

  private fire(e: QueueEvent): void {
    for (const l of [...this.eventListeners]) {
      try {
        l(e);
      } catch (err) {
        console.error(err);
      }
    }
  }

  private buildSnapshot(): QueueSnapshot {
    const jobs: Record<string, JobView> = {};
    for (const id of this.order) jobs[id] = { state: 'queued' };
    if (this.running) jobs[this.running.id] = { state: 'running', progress: this.running.progress };
    return { version: this.deps.version, jobs, meta: this.meta, paused: this.pauses.size > 0, secondsPerAudioSecond: this.rate };
  }

  private emit(): void {
    this.snap = this.buildSnapshot();
    for (const l of [...this.listeners]) l();
  }
}
