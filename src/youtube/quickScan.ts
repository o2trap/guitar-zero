/**
 * YouTube quick scan: play the embedded video at 2x, capture our own tab's audio, gate out ads /
 * buffering / pauses, map every captured sample to SONG time, analyse, and build the chart.
 *
 * Never downloads YouTube media: audio comes only from `capture` (getDisplayMedia of this tab).
 *
 * Flow
 *  1. Pick the rate: 2 if `getAvailablePlaybackRates()` has it, else the fastest available <= 2.
 *     seekTo(0), setPlaybackRate(rate), playVideo(); wait for PLAYING (autoplay may be blocked: the
 *     user then has to press play; progress reports status 'paused'); confirm `getPlaybackRate()`
 *     (adopting what the player reports if it refuses our rate).
 *  2. Main pass: each recorder block is timestamped with `player.getCurrentTime()` (song time, never
 *     wall clock), judged by `PlaybackGate` (state + progress-rate check vs AudioContext time) and
 *     fed to `CaptureTimeline` (probation, segments, latency-corrected anchors).
 *  3. Gap fill: when the video ends, uncovered song ranges longer than `minGapSec` (ignoring the
 *     unavoidable warm-up sliver at 0 and the tail) are re-captured by seeking to just before each
 *     gap; at most `maxGapPasses` seeks in total. Anything still missing is left out of the chart
 *     (no chords/strums there) and reported through `coverage`.
 *  4. Pause, restore rate 1 (and mute state), stop the recorder; concatenate the captured audio in
 *     song order, analyse it with `analyzeAudioRaw(..., { timeScale: rate })` in the worker, map
 *     chord and beat times through the TimeMap to song time, derive bpm from the mapped beats and
 *     build the three levels in song time. `Chart.duration` = player duration.
 *
 * The caller owns `capture` (call `capture.stop()` when done) and the player.
 */
import type { BeatInfo, Chart, ChordEvent } from '../types';
import { analyzeAudioRaw } from '../analysis/client';
import { buildAllLevels } from '../analysis/difficulty';
import type { RawAnalysis } from '../analysis/essentiaAnalyzer';
import { medianInterval, mergeIdentical, normalizeEvents } from '../analysis/segments';
import { CaptureError, type TabCapture } from './capture';
import { DEFAULT_GATE_OPTIONS, PlaybackGate, type GateStatus, type PlaybackGateOptions } from './gate';
import type { Recorder, RecorderBlock } from './recorder';
import { CaptureTimeline, DEFAULT_CAPTURE_LATENCY_SEC, type CapturedAudio, type TimeMap } from './timeMap';
import { YT_STATE, type YtPlayer } from './ytApi';

export type { Recorder, RecorderBlock } from './recorder';

export type ScanPhase = 'capturing' | 'paused-ad' | 'buffering' | 'analysing' | 'done';

export interface ScanProgress {
  /** 'paused-ad' covers ads, stalls and pauses (see `status` for which). */
  phase: ScanPhase;
  /** Player position (song seconds). */
  songTime: number;
  /** Song length (0 until known). */
  duration: number;
  /** 0..1 of the song captured so far. */
  coverage: number;
  /** Raw gate status while capturing. */
  status?: GateStatus;
  /** True while re-capturing missed ranges after the main pass. */
  fillingGaps?: boolean;
  /** 0..1 analysis progress while `phase === 'analysing'`. */
  analysis?: number;
  /** Playback rate used for the scan. */
  rate?: number;
}

export type ScanErrorCode = 'no-duration' | 'too-long' | 'no-audio' | 'silent' | 'stalled' | 'recorder-failed';

export class ScanError extends Error {
  readonly code: ScanErrorCode;
  constructor(code: ScanErrorCode, message: string) {
    super(message);
    this.name = 'ScanError';
    this.code = code;
  }
}

/** Pluggable parts (tests replace them; the defaults are the browser implementations). */
export interface QuickScanDeps {
  startRecorder(stream: MediaStream, onBlock: (b: RecorderBlock) => void): Promise<Recorder>;
  analyze(
    audio: { samples: Float32Array; sampleRate: number },
    timeScale: number,
    onProgress: (fraction: number) => void,
    signal?: AbortSignal,
  ): Promise<RawAnalysis>;
}

export interface QuickScanOptions {
  /** Preferred playback rate. Default 2. */
  targetRate?: number;
  /**
   * Player -> worklet capture latency in context (wall) seconds; 0.1 s wall = 0.2 s of song time
   * at 2x. An approximation; residual error is corrected by the user's latency offset setting.
   */
  captureLatencySec?: number;
  /** Max re-seeks to fill gaps after the main pass. Default 4. */
  maxGapPasses?: number;
  /** Ignore uncovered ranges shorter than this (song seconds). Default 0.75. */
  minGapSec?: number;
  /** Fail with ScanError('stalled') after this long (context s) without accepted audio. Default 120. */
  noProgressTimeoutSec?: number;
  /** Refuse songs longer than this (memory bound). Default 20 min. */
  maxDurationSec?: number;
  gate?: PlaybackGateOptions;
  /**
   * Probation hold (context s), see CaptureTimeline. Must exceed the worst ad-detection lag: the
   * IFrame API keeps extrapolating getCurrentTime() for up to ~1 s of song time while it believes
   * the video plays. Default 0.4 + 1 / rate (0.9 s at 2x).
   */
  holdSec?: number;
  /** Called with the captured audio + time map before analysis (diagnostics/tests). */
  onCaptured?: (captured: CapturedAudio) => void;
  deps?: Partial<QuickScanDeps>;
}

const CLEAN_TRIM_SEC = 0.15;
const RATE_EPS = 0.01;
/** Report progress at most this often (context seconds), plus on phase changes. */
const PROGRESS_EVERY_SEC = 0.25;
/** Recorder watchdog: fail if no block arrives for this long (wall ms). */
const RECORDER_SILENCE_MS = 5000;

const defaultDeps: QuickScanDeps = {
  async startRecorder(stream, onBlock) {
    const { startWorkletRecorder } = await import('./recorder');
    return startWorkletRecorder(stream, onBlock);
  },
  analyze(audio, timeScale, onProgress, signal) {
    return analyzeAudioRaw(audio, (p) => onProgress(p.progress), { signal, timeScale });
  },
};

/** 2 if available, else the fastest available rate <= target (>= 1). */
export function chooseScanRate(available: readonly number[], target = 2): number {
  const ok = available.filter((r) => Number.isFinite(r) && r > 0 && r <= target + 1e-9);
  if (ok.some((r) => Math.abs(r - target) < 1e-9)) return target;
  return Math.max(1, ...ok);
}

export function runQuickScan(
  player: YtPlayer,
  capture: TabCapture,
  onProgress: (p: ScanProgress) => void,
  signal?: AbortSignal,
  options: QuickScanOptions = {},
): Promise<Chart> {
  return new ScanRun(player, capture, onProgress, signal, options).run();
}

interface Waiter {
  pred: () => boolean;
  deadline: number;
  resolve: (ok: boolean) => void;
  reject: (err: Error) => void;
}

class ScanRun {
  private readonly deps: QuickScanDeps;
  private readonly gate: PlaybackGate;
  private readonly latency: number;
  private readonly targetRate: number;
  private timeline: CaptureTimeline | null = null;
  private recorder: Recorder | null = null;
  private waiters: Waiter[] = [];
  private failure: Error | null = null;
  private capturing = false;
  private rate = 1;
  private rateConfirmed = false;
  private duration = 0;
  private ctxNow = 0;
  private lastAcceptCtx = 0;
  private lastRateFixCtx = -Infinity;
  private lastBlockWall = 0;
  private blockSec = 0.1;
  private fillingGaps = false;
  private lastEmitCtx = -Infinity;
  private lastPhase: ScanPhase | null = null;

  constructor(
    private readonly player: YtPlayer,
    private readonly capture: TabCapture,
    private readonly onProgress: (p: ScanProgress) => void,
    private readonly signal: AbortSignal | undefined,
    private readonly options: QuickScanOptions,
  ) {
    this.deps = { ...defaultDeps, ...options.deps };
    this.latency = options.captureLatencySec ?? DEFAULT_CAPTURE_LATENCY_SEC;
    // The warm-up must outlast the audio still in the capture pipe after a (re)start.
    this.gate = new PlaybackGate({
      warmupSec: Math.max(DEFAULT_GATE_OPTIONS.warmupSec, this.latency + 0.25),
      ...options.gate,
    });
    this.targetRate = options.targetRate ?? 2;
  }

  async run(): Promise<Chart> {
    if (this.signal?.aborted) throw abortError();
    if (this.capture.ended) throw new CaptureError('ended', 'Tab capture has already stopped. Share the tab again.');

    const cleanups: Array<() => void> = [];
    cleanups.push(this.player.onError((e) => this.fail(e)));
    cleanups.push(
      this.capture.onEnded(() =>
        this.fail(new CaptureError('ended', 'Tab sharing stopped during the scan. Share the tab again to retry.')),
      ),
    );
    const onAbort = () => this.fail(abortError());
    this.signal?.addEventListener('abort', onAbort, { once: true });
    cleanups.push(() => this.signal?.removeEventListener('abort', onAbort));

    const wasMuted = this.player.isMuted();
    let restored = false;
    const restorePlayer = () => {
      if (restored) return;
      restored = true;
      this.player.pauseVideo();
      this.player.setPlaybackRate(1);
      if (wasMuted) this.player.mute();
    };

    try {
      // A muted player would make the captured audio silent (local playback is suppressed instead).
      if (wasMuted) this.player.unMute();
      await this.startRecording(cleanups);
      await this.capturePhase();
      restorePlayer();
      const captured = this.finishRecording();
      cleanups.forEach((f) => f());
      cleanups.length = 0;
      await this.recorder?.stop();
      this.recorder = null;
      return await this.analysePhase(captured);
    } finally {
      this.capturing = false;
      cleanups.forEach((f) => f());
      restorePlayer();
      await this.recorder?.stop().catch(() => undefined);
    }
  }

  /* ------------------------------------- recording ------------------------------------- */

  private async startRecording(cleanups: Array<() => void>): Promise<void> {
    let recorder: Recorder;
    try {
      recorder = await this.deps.startRecorder(this.capture.stream, (b) => this.onBlock(b));
    } catch (err) {
      throw new ScanError('recorder-failed', `Could not start the audio recorder (${(err as Error)?.message ?? err}).`);
    }
    this.recorder = recorder;
    this.throwIfFailed();
    this.ctxNow = recorder.currentTime();
    this.lastAcceptCtx = this.ctxNow;
    this.lastBlockWall = Date.now();
    this.capturing = true;
    const watchdog = setInterval(() => {
      if (this.capturing && Date.now() - this.lastBlockWall > RECORDER_SILENCE_MS) {
        this.fail(new ScanError('recorder-failed', 'The tab audio recorder stopped delivering audio.'));
      }
    }, 1000);
    cleanups.push(() => clearInterval(watchdog));
  }

  private onBlock(b: RecorderBlock): void {
    const recorder = this.recorder;
    const timeline = this.timeline;
    if (!this.capturing || !recorder || this.failure) return;
    const p = this.player;
    const arrival = recorder.currentTime();
    this.lastBlockWall = Date.now();
    this.blockSec = b.samples.length / recorder.sampleRate;
    if (!timeline) {
      // Not set up yet (rate not chosen): keep the clock moving only.
      this.ctxNow = arrival;
      this.lastAcceptCtx = arrival;
      this.checkWaiters();
      return;
    }
    const songTime = p.getCurrentTime();
    const state = p.getPlayerState();

    const d = this.gate.update({ ctxTime: arrival, songTime, state, rate: this.rate });
    timeline.push(
      { samples: b.samples, songTime, rate: this.rate, arrivalDelaySec: Math.max(0, arrival - b.endTime) },
      d,
    );
    if (d.accept) this.lastAcceptCtx = arrival;
    this.ctxNow = arrival;

    // Keep the rate where we want it (keyboard shortcuts, the settings menu...).
    if (
      this.rateConfirmed &&
      state === YT_STATE.PLAYING &&
      Math.abs(p.getPlaybackRate() - this.rate) > RATE_EPS &&
      arrival - this.lastRateFixCtx > 1
    ) {
      p.setPlaybackRate(this.rate);
      this.lastRateFixCtx = arrival;
    }

    this.emitCapture(d.status, songTime, arrival);

    const timeout = this.options.noProgressTimeoutSec ?? 120;
    if (arrival - this.lastAcceptCtx > timeout) {
      this.fail(
        new ScanError('stalled', 'The video has not played for a while. Press play on the video, or try again later.'),
      );
      return;
    }
    this.checkWaiters();
  }

  private emitCapture(status: GateStatus, songTime: number, ctx: number): void {
    const phase: ScanPhase =
      status === 'buffering' ? 'buffering' : status === 'ad-or-stalled' || status === 'paused' ? 'paused-ad' : 'capturing';
    if (phase === this.lastPhase && ctx - this.lastEmitCtx < PROGRESS_EVERY_SEC) return;
    this.lastPhase = phase;
    this.lastEmitCtx = ctx;
    this.emit({
      phase,
      songTime,
      duration: this.duration,
      coverage: this.duration > 0 && this.timeline ? this.timeline.coverage(this.duration) : 0,
      status,
      fillingGaps: this.fillingGaps,
      rate: this.rate,
    });
  }

  private emit(p: ScanProgress): void {
    try {
      this.onProgress(p);
    } catch {
      // A throwing progress listener must not kill the scan.
    }
  }

  /* -------------------------------------- control -------------------------------------- */

  private async capturePhase(): Promise<void> {
    const p = this.player;
    this.rate = chooseScanRate(p.getAvailablePlaybackRates(), this.targetRate);
    this.timeline = new CaptureTimeline({
      sampleRate: this.recorder!.sampleRate,
      captureLatencySec: this.latency,
      holdSec: this.options.holdSec ?? 0.4 + 1 / this.rate,
      cleanTrimSec: CLEAN_TRIM_SEC,
    });
    p.seekTo(0);
    p.setPlaybackRate(this.rate);
    p.playVideo();
    await this.waitUntil(() => p.getPlayerState() === YT_STATE.PLAYING, Infinity);

    if (!(await this.waitUntil(() => p.getDuration() > 0, 5))) {
      throw new ScanError('no-duration', 'This video has no fixed length (live stream?) and cannot be scanned.');
    }
    this.duration = p.getDuration();
    const maxDuration = this.options.maxDurationSec ?? 20 * 60;
    if (this.duration > maxDuration) {
      throw new ScanError('too-long', `Videos longer than ${Math.round(maxDuration / 60)} minutes cannot be quick-scanned.`);
    }

    if (Math.abs(p.getPlaybackRate() - this.rate) > RATE_EPS) {
      p.setPlaybackRate(this.rate);
      const ok = await this.waitUntil(() => Math.abs(p.getPlaybackRate() - this.rate) <= RATE_EPS, 2);
      if (!ok) {
        // The player refuses our rate: scan at whatever it plays (the gate checks progress at this rate).
        const r = p.getPlaybackRate();
        if (r > 0 && Number.isFinite(r)) this.rate = r;
      }
    }
    this.rateConfirmed = true;

    // Main pass: until the video ends.
    await this.waitUntil(() => this.reachedEnd(), Infinity);

    // Gap fill.
    this.fillingGaps = true;
    const maxPasses = this.options.maxGapPasses ?? 4;
    for (let pass = 0; pass < maxPasses; pass++) {
      // Commit what the previous pass captured (clean stop) before looking for gaps.
      this.timeline!.drop(false);
      this.gate.reset();
      const gap = this.remainingGaps()[0];
      if (!gap) break;
      const from = Math.max(0, gap[0] - this.preroll());
      const target = Math.min(this.duration, gap[1] + this.postroll());
      p.seekTo(from);
      p.setPlaybackRate(this.rate);
      p.playVideo();
      const started = await this.waitUntil(
        () => p.getPlayerState() === YT_STATE.PLAYING && Math.abs(p.getCurrentTime() - from) < 2 + 2 * this.rate,
        15,
      );
      if (!started) continue;
      const budget = (target - from) / this.rate + 30;
      await this.waitUntil(
        () => this.reachedEnd() || (p.getPlayerState() === YT_STATE.PLAYING && p.getCurrentTime() >= target),
        budget,
      );
    }
  }

  private reachedEnd(): boolean {
    const s = this.player.getPlayerState();
    if (s === YT_STATE.ENDED) return true;
    return (
      this.duration > 0 &&
      this.player.getCurrentTime() >= this.duration - 0.25 &&
      s !== YT_STATE.PLAYING &&
      s !== YT_STATE.BUFFERING
    );
  }

  /** Song seconds lost after a (re)start: warm-up + latency + one block. */
  private warmupLossSong(): number {
    return this.rate * (this.gate.options.warmupSec + this.latency + this.blockSec);
  }

  private preroll(): number {
    return this.warmupLossSong() + 0.25 * this.rate;
  }

  private postroll(): number {
    return this.rate * (CLEAN_TRIM_SEC + this.latency + this.blockSec + 0.2);
  }

  /** Gaps worth re-capturing (not the unavoidable warm-up sliver at 0, not the last moments). */
  remainingGaps(): Array<[number, number]> {
    const d = this.duration;
    const headAllowance = this.warmupLossSong() + 0.3;
    const tailAllowance = this.rate * (CLEAN_TRIM_SEC + this.latency + this.blockSec) + 1;
    return this.timeline!.gaps(d, this.options.minGapSec ?? 0.75).filter(
      ([a, b]) => !(a <= 0.05 && b <= headAllowance) && !(b >= d - 0.05 && a >= d - tailAllowance),
    );
  }

  private finishRecording(): CapturedAudio {
    this.capturing = false;
    const timeline = this.timeline;
    if (!timeline) throw new ScanError('no-audio', 'No audio was captured.');
    timeline.flush();
    const captured = timeline.build();
    this.options.onCaptured?.(captured);
    const sr = captured.sampleRate;
    if (captured.samples.length < 2 * sr) {
      throw new ScanError(
        'no-audio',
        'Almost no audio was captured. Make sure the video plays (no ads blocking it) and tab audio is shared.',
      );
    }
    if (rms(captured.samples) < 1e-4) {
      throw new ScanError(
        'silent',
        'The captured tab audio is silent. Unmute the video, keep its volume up and make sure "Share tab audio" was on.',
      );
    }
    return captured;
  }

  private async analysePhase(captured: CapturedAudio): Promise<Chart> {
    const base = { duration: this.duration, rate: this.rate, fillingGaps: false };
    const coverage = coverageFromMap(captured.map, this.duration);
    this.emit({ phase: 'analysing', songTime: this.duration, coverage, analysis: 0, ...base });
    const raw = await this.deps.analyze(
      { samples: captured.samples, sampleRate: captured.sampleRate },
      this.rate,
      (f) => this.emit({ phase: 'analysing', songTime: this.duration, coverage, analysis: f, ...base }),
      this.signal,
    );
    if (this.signal?.aborted) throw abortError();
    const chart = mapAnalysisToSong(raw, captured.map, this.duration, this.rate);
    this.emit({ phase: 'done', songTime: this.duration, coverage, analysis: 1, ...base });
    return chart;
  }

  /* -------------------------------------- waiting -------------------------------------- */

  /** Resolve true once `pred()` holds (checked on every block), false after `timeoutSec` of context time. */
  private waitUntil(pred: () => boolean, timeoutSec: number): Promise<boolean> {
    if (this.failure) return Promise.reject(this.failure);
    if (pred()) return Promise.resolve(true);
    return new Promise<boolean>((resolve, reject) => {
      this.waiters.push({ pred, deadline: this.ctxNow + timeoutSec, resolve, reject });
    });
  }

  private checkWaiters(): void {
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) {
      let ok = false;
      try {
        ok = w.pred();
      } catch (err) {
        w.reject(err instanceof Error ? err : new Error(String(err)));
        continue;
      }
      if (ok) w.resolve(true);
      else if (this.ctxNow >= w.deadline) w.resolve(false);
      else this.waiters.push(w);
    }
  }

  private fail(err: Error): void {
    if (this.failure) return;
    this.failure = err;
    const ws = this.waiters;
    this.waiters = [];
    ws.forEach((w) => w.reject(err));
  }

  private throwIfFailed(): void {
    if (this.failure) throw this.failure;
  }
}

/* ------------------------------------ time mapping (pure) ------------------------------------ */

export interface MapAnalysisOptions {
  /** Chord events are carried across uncovered song ranges up to this long (song s). Default 1. */
  maxBridgeSec?: number;
}

/**
 * Map analysis output (in capture seconds) to song time and build the chart:
 *  - chord events are split at map seams; parts of one event are re-joined across coverage gaps
 *    <= `maxBridgeSec`; small gaps between different chords are closed at their midpoint; longer
 *    uncovered ranges are left empty (no chords, no strums);
 *  - beats are mapped, sorted and de-duplicated (seams can double a beat); bpm = 60 / median IBI;
 *  - levels are built in song time with `buildAllLevels`.
 */
export function mapAnalysisToSong(
  raw: RawAnalysis,
  map: TimeMap,
  duration: number,
  timeScale: number,
  opts: MapAnalysisOptions = {},
): Chart {
  const maxBridge = opts.maxBridgeSec ?? 1;
  const segs = map.segments;
  const parts: ChordEvent[] = [];
  for (const e of raw.chords) {
    const c0 = e.time;
    const c1 = e.time + e.duration;
    if (!(c1 > c0) || segs.length === 0) continue;
    const i0 = Math.max(0, map.indexAt(c0, 'start'));
    const i1 = map.indexAt(c1, 'end');
    let part: ChordEvent | null = null;
    for (let k = i0; k <= i1; k++) {
      const s = segs[k];
      const a = k === 0 ? c0 : Math.max(c0, s.captureStart);
      const b = k === segs.length - 1 ? c1 : Math.min(c1, s.captureStart + s.duration);
      if (!(b > a)) continue;
      const s0 = s.songStart + s.rate * (a - s.captureStart);
      const s1 = s.songStart + s.rate * (b - s.captureStart);
      if (part && s0 >= part.time && s0 - (part.time + part.duration) <= maxBridge) {
        part.duration = Math.max(part.duration, s1 - part.time);
      } else {
        if (part) parts.push(part);
        part = { ...e, time: s0, duration: s1 - s0 };
      }
    }
    if (part) parts.push(part);
  }
  const chords = closeSmallGaps(mergeIdentical(normalizeEvents(parts, duration > 0 ? duration : undefined)), maxBridge);

  const mapped = raw.beat.beats
    .map((t) => map.toSongTime(t))
    .filter((t) => Number.isFinite(t) && t >= 0 && (!(duration > 0) || t < duration))
    .sort((a, b) => a - b);
  const ibi0 = medianInterval(mapped);
  const beats: number[] = [];
  for (const t of mapped) {
    if (beats.length === 0 || t - beats[beats.length - 1] > 0.4 * ibi0) beats.push(t);
  }
  const ibi = medianInterval(beats);
  const beat: BeatInfo = {
    bpm: ibi > 0 ? 60 / ibi : raw.beat.bpm / (timeScale > 0 ? timeScale : 1),
    beats,
    confidence: raw.beat.confidence,
  };
  return { chords, beat, duration, levels: buildAllLevels(chords, beat, duration), version: raw.version };
}

function closeSmallGaps(events: ChordEvent[], maxGap: number): ChordEvent[] {
  const out = events.map((e) => ({ ...e }));
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1];
    const cur = out[i];
    const gap = cur.time - (prev.time + prev.duration);
    if (gap > 1e-9 && gap <= maxGap) {
      const mid = prev.time + prev.duration + gap / 2;
      prev.duration = mid - prev.time;
      cur.duration = cur.time + cur.duration - mid;
      cur.time = mid;
    }
  }
  return out;
}

function coverageFromMap(map: TimeMap, duration: number): number {
  if (!(duration > 0)) return 0;
  let covered = 0;
  for (const [a, b] of map.songRanges()) covered += Math.max(0, Math.min(duration, b) - Math.max(0, a));
  return Math.min(1, covered / duration);
}

function rms(x: Float32Array): number {
  let e = 0;
  for (let i = 0; i < x.length; i++) e += x[i] * x[i];
  return x.length ? Math.sqrt(e / x.length) : 0;
}

function abortError(): Error {
  return typeof DOMException === 'function'
    ? new DOMException('Scan aborted', 'AbortError')
    : Object.assign(new Error('Scan aborted'), { name: 'AbortError' });
}
