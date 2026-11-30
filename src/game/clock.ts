/**
 * SongClock — song time derived from an AudioContext-like clock.
 *
 * Song time advances at `rate` song-seconds per context-second (rate 0.5 =
 * half-speed practice). Two positions are exposed:
 *
 *   audioTime() — where the audio *source* is (use as the `offset` when you
 *                 (re)start an AudioBufferSourceNode / sync a media element).
 *   now()       — what the player is *hearing*: audioTime minus output latency
 *                 (`outputLatency + baseLatency`, read live because Bluetooth
 *                 devices change it). Use this for the highway and judging.
 *
 * While paused both return the paused position (no latency offset), so resuming
 * with `start(clock.audioTime(), rate)` continues seamlessly.
 */

export interface TimeSource {
  readonly currentTime: number;
  readonly outputLatency?: number;
  readonly baseLatency?: number;
}

export interface SongClockOptions {
  /** Subtract output/base latency in `now()`. Default true. */
  compensateLatency?: boolean;
}

export class SongClock {
  private readonly source: TimeSource;
  private readonly compensate: boolean;
  private anchorCtx = 0;
  private anchorSong = 0;
  private _rate = 1;
  private _running = false;

  constructor(source: TimeSource, opts: SongClockOptions = {}) {
    this.source = source;
    this.compensate = opts.compensateLatency ?? true;
  }

  get running(): boolean { return this._running; }
  get rate(): number { return this._rate; }

  /** Output latency in context seconds (0 if unknown or compensation disabled). */
  latency(): number {
    if (!this.compensate) return 0;
    const o = Number(this.source.outputLatency) || 0;
    const b = Number(this.source.baseLatency) || 0;
    return Math.max(0, o) + Math.max(0, b);
  }

  /** Start (or resume) playback from `songTime` at `rate`. */
  start(songTime: number, rate: number = this._rate): void {
    this._rate = sanitizeRate(rate);
    this.anchorSong = songTime;
    this.anchorCtx = this.source.currentTime;
    this._running = true;
  }

  /** Pause; returns the paused song position. */
  pause(): number {
    if (this._running) {
      this.anchorSong = this.audioTime();
      this._running = false;
    }
    return this.anchorSong;
  }

  /** Jump to `t` (keeps running/paused state). */
  seek(t: number): void {
    this.anchorSong = t;
    this.anchorCtx = this.source.currentTime;
  }

  /** Change playback rate without a jump in song time. */
  setRate(r: number): void {
    if (this._running) {
      this.anchorSong = this.audioTime();
      this.anchorCtx = this.source.currentTime;
    }
    this._rate = sanitizeRate(r);
  }

  /** Position of the audio source (no latency compensation). */
  audioTime(): number {
    if (!this._running) return this.anchorSong;
    return this.anchorSong + (this.source.currentTime - this.anchorCtx) * this._rate;
  }

  /** Song time the player is hearing right now. */
  now(): number {
    if (!this._running) return this.anchorSong;
    return this.audioTime() - this.latency() * this._rate;
  }

  /**
   * Convert a context timestamp (e.g. an input event mapped to
   * `AudioContext.currentTime`) to heard song time.
   */
  songTimeAt(ctxTime: number): number {
    if (!this._running) return this.anchorSong;
    return this.anchorSong + (ctxTime - this.anchorCtx - this.latency()) * this._rate;
  }
}

function sanitizeRate(r: number): number {
  return Number.isFinite(r) && r > 0 ? r : 1;
}
