/**
 * Transport — where song time and playback come from for one run.
 *
 * - BufferTransport: the stage-1 Web Audio path (decoded file + SongClock).
 *   Supports a silent lead-in (negative start time) for a sample-accurate count-in.
 * - YouTubeTransport: an embedded YouTube player, timed by VideoClock
 *   (`player.getCurrentTime()` smoothed). No lead-in: the engine counts in on
 *   the wall clock with the video paused at 0, then calls `play(0)`.
 *
 * Every time here is SONG time (seconds into the original recording).
 */
import { SongClock } from '../../game/clock';
import { MAX_RATE, MIN_RATE, practiceRates, snapRate } from './rates';

export interface Transport {
  /** Song time the player is hearing now. Negative during a lead-in. */
  now(): number;
  /** Start/resume from song time `at` (default: where it is). */
  play(at?: number): void;
  pause(): void;
  /** Jump to `t`, keeping the playing/paused state. */
  seek(t: number): void;
  /** Request a playback rate; returns the rate actually applied (YouTube snaps to its list). */
  setRate(r: number): number;
  readonly rate: number;
  /** Practice rates on offer in [0.5, 1], or null when any rate works (5% steps). */
  readonly rates: readonly number[] | null;
  /** True when slower rates keep the original pitch. */
  readonly pitchPreserved: boolean;
  readonly duration: number;
  /** Media can't advance (ad, buffering, stall) although we asked it to play. */
  readonly stalled: boolean;
  /** `play(negative)` runs a silent pre-roll on the same clock. */
  readonly leadIn: boolean;
  /**
   * The AudioContext song time is computed from, if any (Web Audio transport).
   * Lets a mic on the same context map strum times exactly (input.ts). Null = other clock (YouTube).
   */
  readonly clockContext?: { readonly currentTime: number } | null;
  /** Called when the media reaches its end by itself. Returns an unsubscribe. */
  onEnded(cb: () => void): () => void;
  /** 0..1 music volume. */
  setVolume(v: number): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Web Audio

export class BufferTransport implements Transport {
  private readonly ctx: AudioContext;
  private readonly buffer: AudioBuffer;
  private readonly clock: SongClock;
  private readonly gain: GainNode;
  private src: AudioBufferSourceNode | null = null;
  private running = false;
  private _rate = 1;
  readonly rates = null;
  readonly pitchPreserved = false;
  readonly stalled = false;
  readonly leadIn = true;

  get clockContext(): AudioContext {
    return this.ctx;
  }

  constructor(ctx: AudioContext, buffer: AudioBuffer, volume = 1) {
    this.ctx = ctx;
    this.buffer = buffer;
    this.clock = new SongClock(ctx);
    this.gain = ctx.createGain();
    this.gain.gain.value = volume;
    this.gain.connect(ctx.destination);
  }

  get duration(): number {
    return this.buffer.duration;
  }

  get rate(): number {
    return this._rate;
  }

  now(): number {
    return this.clock.now();
  }

  play(at: number = this.clock.now()): void {
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    this.stopSource();
    this.clock.start(at, this._rate);
    this.running = true;
    if (at >= this.buffer.duration) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this._rate;
    src.connect(this.gain);
    const now = this.ctx.currentTime;
    if (at >= 0) src.start(now, at);
    else src.start(now + -at / this._rate, 0);
    this.src = src;
  }

  pause(): void {
    this.clock.pause();
    this.stopSource();
    this.running = false;
  }

  seek(t: number): void {
    if (this.running) this.play(t);
    else this.clock.seek(t);
  }

  setRate(r: number): number {
    const s = Math.min(MAX_RATE, Math.max(MIN_RATE, Math.round(r * 100) / 100));
    if (s === this._rate) return s;
    const t = this.clock.now();
    this._rate = s;
    // Restart the source at the heard position; SongClock re-anchors.
    if (this.running) this.play(t);
    else this.clock.setRate(s);
    return s;
  }

  onEnded(_cb: () => void): () => void {
    // The engine ends file songs from the clock (it keeps running past the buffer).
    return () => undefined;
  }

  setVolume(v: number): void {
    this.gain.gain.setTargetAtTime(Math.min(1, Math.max(0, v)), this.ctx.currentTime, 0.02);
  }

  private stopSource(): void {
    if (!this.src) return;
    try {
      this.src.stop();
    } catch {
      /* not started */
    }
    this.src.disconnect();
    this.src = null;
  }

  dispose(): void {
    this.pause();
    this.gain.disconnect();
  }
}

// ---------------------------------------------------------------------------
// YouTube

/** YT.PlayerState values. */
export const YT_STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } as const;

/** The parts of the `src/youtube/ytApi` YtPlayer wrapper this file needs. */
export interface VideoPlayerLike {
  getCurrentTime(): number;
  getPlayerState(): number;
  getDuration(): number;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(t: number): void;
  setPlaybackRate(r: number): void;
  getAvailablePlaybackRates(): number[];
  onStateChange(cb: (state: number) => void): unknown;
  setVolume?(v: number): void;
  unMute?(): void;
  /** Player errors after ready (video removed, embedding blocked…). Returns an unsubscribe. */
  onError?(cb: (err: unknown) => void): unknown;
  destroy?(): void;
}

/** The parts of `src/youtube/videoClock` VideoClock this file needs. */
export interface VideoClockLike {
  now(): number;
  /** Video not advancing although it should (ads, buffering, stalls). */
  readonly stalled: boolean;
  /** Force a re-anchor (VideoClock: call after seek / rate change). */
  invalidate?(): void;
  dispose?(): void;
}

/**
 * Detects a video that "plays" but doesn't move: an ad (the IFrame API keeps
 * reporting the content's frozen time), buffering, or a stall. Pure: feed it
 * the raw player time/state and a wall clock in ms.
 */
export class StallDetector {
  private lastT = Number.NaN;
  private lastChange = 0;

  /** `thresholdMs`: how long the time may stand still before it counts as stalled. */
  constructor(private readonly thresholdMs = 300) {}

  sample(mediaTime: number, state: number, wallMs: number): boolean {
    if (!(Math.abs(mediaTime - this.lastT) < 1e-3)) {
      this.lastT = mediaTime;
      this.lastChange = wallMs;
    }
    if (state === YT_STATE.ENDED || state === YT_STATE.PAUSED || state === YT_STATE.CUED) return false;
    if (state === YT_STATE.BUFFERING) return true;
    return wallMs - this.lastChange > this.thresholdMs;
  }
}

/** Adds `stalled` (via StallDetector) to a smoothing clock such as `src/youtube` VideoClock. */
export function withStallDetection(
  base: { now(): number; invalidate?(): void },
  player: Pick<VideoPlayerLike, 'getCurrentTime' | 'getPlayerState'>,
  wall: () => number = () => performance.now(),
): VideoClockLike {
  const det = new StallDetector();
  const sample = () => det.sample(player.getCurrentTime(), player.getPlayerState(), wall());
  return {
    now() {
      sample();
      return base.now();
    },
    get stalled() {
      return sample();
    },
    invalidate() {
      base.invalidate?.();
    },
  };
}

/** Media must move this far past the play/seek point before a stall counts. */
const START_EPS = 0.05;

/**
 * After play()/seek(), the video takes a moment (sometimes seconds) to really
 * start. That start-up wait must not count as a stall, or "wait → countdown →
 * play → start-up wait" would loop forever. A stall only counts once the media
 * has advanced past the point we started from.
 */
export class StartGate {
  private from = 0;
  private _started = false;

  arm(from: number): void {
    this.from = from;
    this._started = false;
  }

  /** Feed the raw media time; returns whether playback has really started. */
  observe(mediaTime: number): boolean {
    if (!this._started && Number.isFinite(mediaTime) && mediaTime > this.from + START_EPS) this._started = true;
    return this._started;
  }

  get started(): boolean {
    return this._started;
  }
}

function stateOf(e: unknown, fallback: () => number): number {
  if (typeof e === 'number') return e;
  const d = (e as { data?: unknown } | null)?.data;
  return typeof d === 'number' ? d : fallback();
}

export class YouTubeTransport implements Transport {
  private readonly player: VideoPlayerLike;
  private readonly clock: VideoClockLike;
  private readonly gate = new StartGate();
  private readonly endedCbs = new Set<() => void>();
  private readonly fallbackDuration: number;
  private wantPlaying = false;
  private _rate = 1;
  private disposed = false;
  private readonly unsub: unknown;
  readonly pitchPreserved = true;
  readonly leadIn = false;
  readonly clockContext = null;

  constructor(player: VideoPlayerLike, clock: VideoClockLike, duration = 0) {
    this.player = player;
    this.clock = clock;
    this.fallbackDuration = duration;
    this.unsub = player.onStateChange((e: unknown) => {
      if (this.disposed) return;
      if (stateOf(e, () => player.getPlayerState()) === YT_STATE.ENDED) {
        this.wantPlaying = false;
        for (const cb of [...this.endedCbs]) cb();
      }
    });
  }

  get duration(): number {
    const d = this.player.getDuration();
    return this.fallbackDuration > 0 ? this.fallbackDuration : Number.isFinite(d) && d > 0 ? d : 0;
  }

  get rate(): number {
    return this._rate;
  }

  get rates(): readonly number[] {
    const list = practiceRates(this.safeRates());
    return list.length ? list : [1];
  }

  get stalled(): boolean {
    if (!this.wantPlaying) return false;
    if (!this.gate.observe(this.player.getCurrentTime())) return false;
    if (this.player.getPlayerState() === YT_STATE.ENDED) return false;
    return this.clock.stalled || this.player.getPlayerState() === YT_STATE.BUFFERING;
  }

  now(): number {
    return this.clock.now();
  }

  play(at?: number): void {
    const cur = this.player.getCurrentTime();
    if (at !== undefined && Math.abs(cur - at) > 0.05) {
      this.player.seekTo(Math.max(0, at));
      this.clock.invalidate?.();
    }
    this.gate.arm(at ?? cur);
    this.wantPlaying = true;
    this.player.playVideo();
  }

  pause(): void {
    this.wantPlaying = false;
    this.player.pauseVideo();
  }

  seek(t: number): void {
    this.gate.arm(t);
    this.player.seekTo(Math.max(0, t));
    this.clock.invalidate?.();
  }

  setRate(r: number): number {
    const snapped = snapRate(r, this.safeRates());
    if (snapped !== this._rate) {
      this._rate = snapped;
      this.player.setPlaybackRate(snapped);
      this.clock.invalidate?.();
    }
    return snapped;
  }

  onEnded(cb: () => void): () => void {
    this.endedCbs.add(cb);
    return () => this.endedCbs.delete(cb);
  }

  setVolume(v: number): void {
    this.player.setVolume?.(Math.round(Math.min(1, Math.max(0, v)) * 100));
  }

  private safeRates(): number[] {
    try {
      const r = this.player.getAvailablePlaybackRates();
      return Array.isArray(r) && r.length ? r : [1];
    } catch {
      return [1];
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.endedCbs.clear();
    if (typeof this.unsub === 'function') (this.unsub as () => void)();
    try {
      this.player.pauseVideo();
    } catch {
      /* player already gone */
    }
    this.clock.dispose?.();
    try {
      this.player.destroy?.();
    } catch {
      /* ignore */
    }
  }
}
