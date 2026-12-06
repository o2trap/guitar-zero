/**
 * VideoClock: smooth song time for PLAY mode, driven by the YouTube player.
 *
 * `player.getCurrentTime()` is cheap (cached by the IFrame API) but updates in steps and is
 * corrected whenever the iframe reports in, so reading it every frame gives a jittery highway.
 * VideoClock interpolates with `performance.now()` x playbackRate from an anchor and re-anchors:
 *  - when the player starts/stops PLAYING (paused, buffering, ended, ad: holds the player's time);
 *  - when the playback rate changes;
 *  - when the interpolated time drifts more than `driftSec` (default 50 ms) from a FRESH player
 *    reading (this also covers seeks); a repeated (cached) reading is ignored, and one stuck for
 *    over `staleMs` while PLAYING holds the clock (ad/stall without a state change).
 * Smaller differences are slewed out gradually (at most `maxSlewPerSec` seconds of correction per
 * second of wall time) so the clock never visibly jumps for jitter.
 *
 * All values are song time in seconds. Call `now()` once per animation frame.
 */
import { YT_STATE } from './ytApi';

export interface VideoClockPlayer {
  getCurrentTime(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
}

export interface VideoClockOptions {
  /** Wall clock in milliseconds. Default `performance.now()`. */
  now?: () => number;
  /** Re-anchor when |interpolated - reported| exceeds this (seconds). Default 0.05. */
  driftSec?: number;
  /** Max correction applied per second of wall time for small drifts (seconds/second). Default 0.02. */
  maxSlewPerSec?: number;
  /**
   * If the reported time has not changed for this long while PLAYING (an ad or stall the state
   * doesn't show), hold at the reported time until it moves again. Default 1000 ms.
   */
  staleMs?: number;
}

export class VideoClock {
  private readonly player: VideoClockPlayer;
  private readonly wall: () => number;
  private readonly driftSec: number;
  private readonly maxSlew: number;
  private readonly staleMs: number;
  private lastReported = NaN;
  private lastReportedWall = 0;

  private anchorWall = 0;
  private anchorSong = 0;
  private rate = 1;
  private playing = false;
  private lastWall = 0;
  private _resyncs = 0;

  constructor(player: VideoClockPlayer, opts: VideoClockOptions = {}) {
    this.player = player;
    this.wall = opts.now ?? (() => performance.now());
    this.driftSec = opts.driftSec ?? 0.05;
    this.maxSlew = opts.maxSlewPerSec ?? 0.02;
    this.staleMs = opts.staleMs ?? 1000;
    this.anchor(this.wall(), safe(player.getCurrentTime()));
  }

  /** True while the player is PLAYING. */
  get isPlaying(): boolean {
    return this.playing;
  }

  /** Current playback rate used for interpolation. */
  get playbackRate(): number {
    return this.rate;
  }

  /** Number of hard re-anchors so far (diagnostics/tests). */
  get resyncs(): number {
    return this._resyncs;
  }

  /** Force a re-anchor on the next `now()` (e.g. right after you call seekTo()). */
  invalidate(): void {
    this.playing = false;
  }

  /** Smoothed song time now. */
  now(): number {
    const w = this.wall();
    const reported = safe(this.player.getCurrentTime());
    const state = this.player.getPlayerState();
    const rate = sanitizeRate(this.player.getPlaybackRate());

    // Only a reading that changed since the last call says anything new about the position; the
    // IFrame API normally extrapolates (fresh every call), but a cached value can repeat.
    const fresh = reported !== this.lastReported;
    if (fresh || state !== YT_STATE.PLAYING) {
      this.lastReported = reported;
      this.lastReportedWall = w;
    }
    const stale = !fresh && w - this.lastReportedWall > this.staleMs;

    if (state !== YT_STATE.PLAYING || stale) {
      this.playing = false;
      this.rate = rate;
      this.anchor(w, reported);
      return reported;
    }
    if (!this.playing || rate !== this.rate) {
      this.playing = true;
      this.rate = rate;
      this.hardResync(w, reported);
      return reported;
    }

    const predicted = this.anchorSong + ((w - this.anchorWall) / 1000) * this.rate;
    if (!fresh) return predicted;
    const err = reported - predicted;
    if (Math.abs(err) > this.driftSec) {
      this.hardResync(w, reported);
      return reported;
    }
    // Slew small errors out: shift the anchor by a bounded amount per elapsed wall time.
    const dt = Math.max(0, (w - this.lastWall) / 1000);
    const maxStep = this.maxSlew * dt;
    const step = Math.max(-maxStep, Math.min(maxStep, err));
    this.anchorSong += step;
    this.lastWall = w;
    return this.anchorSong + ((w - this.anchorWall) / 1000) * this.rate;
  }

  private hardResync(w: number, song: number): void {
    this._resyncs++;
    this.anchor(w, song);
  }

  private anchor(w: number, song: number): void {
    this.anchorWall = w;
    this.anchorSong = song;
    this.lastWall = w;
  }
}

function safe(t: number): number {
  return Number.isFinite(t) ? t : 0;
}

function sanitizeRate(r: number): number {
  return Number.isFinite(r) && r > 0 ? r : 1;
}
