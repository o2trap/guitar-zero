/**
 * PlaybackGate (pure): decides, per captured audio block, whether the audio is clean song audio.
 *
 * Inputs per block: AudioContext time when the block arrived, the player's song time
 * (`getCurrentTime()`) and state sampled at that moment, and the playback rate we expect.
 *
 * A block is accepted only when ALL hold:
 *  - the player state is PLAYING;
 *  - song time advances at ~rate x context time over the last `windowSec` of context time
 *    (relative tolerance `tolerance`). This catches ads and stalls that still report PLAYING with a
 *    frozen song time, and a wrong playback rate;
 *  - the current run of good playback is at least `warmupSec` old (context time). After every
 *    (re)start the capture pipeline still carries `captureLatency` of audio from before (silence, an
 *    ad, or the pre-seek position), and the rate check needs a short window to be meaningful.
 *
 * A song-time jump of more than `jumpSec` against the expected advance (seek, skip, ad end that
 * jumps) is a discontinuity: the run restarts and the timeline must start a new segment.
 *
 * Rate anomalies are detected LATE (they need part of a window), so the drop is flagged `suspect`:
 * the timeline then also discards the not-yet-committed audio just before it. State-driven drops
 * (paused, buffering, ended) and jumps are reported promptly by the player and are not suspect.
 */
import { YT_STATE } from './ytApi';

export type GateStatus = 'playing' | 'buffering' | 'ad-or-stalled' | 'paused' | 'ended';

export interface GateSample {
  /** AudioContext time (seconds) when the block arrived / the player was sampled. */
  ctxTime: number;
  /** `player.getCurrentTime()` at that moment. */
  songTime: number;
  /** `player.getPlayerState()` at that moment. */
  state: number;
  /** Expected playback rate (song seconds per context second). */
  rate: number;
}

export interface GateDecision {
  accept: boolean;
  status: GateStatus;
  /** Song time jumped: audio after this belongs to a new timeline segment. */
  discontinuity: boolean;
  /** Drop caused by a late-detected rate anomaly: recent unconfirmed audio may be bad too. */
  suspect: boolean;
  /** PLAYING and progressing, but still inside the warm-up after a (re)start. */
  warmingUp: boolean;
}

export interface PlaybackGateOptions {
  /** Relative tolerance on the measured progress rate. Default 0.25. */
  tolerance?: number;
  /** Context seconds over which the progress rate is measured. Default 0.5. */
  windowSec?: number;
  /** Minimum context span needed to judge the rate. Default 0.15. */
  minSpanSec?: number;
  /** Context seconds of good playback after a (re)start before audio is accepted. Default 0.4. */
  warmupSec?: number;
  /** Song-time jump (vs. expected advance) treated as a seek/discontinuity. Default 0.5. */
  jumpSec?: number;
}

export const DEFAULT_GATE_OPTIONS: Required<PlaybackGateOptions> = {
  tolerance: 0.25,
  windowSec: 0.5,
  minSpanSec: 0.15,
  warmupSec: 0.4,
  jumpSec: 0.5,
};

interface Point {
  ctx: number;
  song: number;
}

export class PlaybackGate {
  readonly options: Required<PlaybackGateOptions>;
  private runStart: number | null = null;
  private history: Point[] = [];
  private _status: GateStatus = 'paused';
  /** Status shown while warming up after an anomaly (keeps the UI from flickering). */
  private stickyStatus: GateStatus | null = null;
  private lastRate = 0;

  constructor(options: PlaybackGateOptions = {}) {
    this.options = { ...DEFAULT_GATE_OPTIONS, ...options };
  }

  get status(): GateStatus {
    return this._status;
  }

  /** Forget everything (e.g. after we seek on purpose). */
  reset(): void {
    this.runStart = null;
    this.history = [];
    this.stickyStatus = null;
    this._status = 'paused';
  }

  update(s: GateSample): GateDecision {
    const o = this.options;
    const drop = (status: GateStatus, extra: Partial<GateDecision> = {}): GateDecision => {
      this._status = status;
      return { accept: false, status, discontinuity: false, suspect: false, warmingUp: false, ...extra };
    };

    if (s.state !== YT_STATE.PLAYING) {
      this.runStart = null;
      this.history = [];
      this.stickyStatus = null;
      const status: GateStatus =
        s.state === YT_STATE.ENDED ? 'ended' : s.state === YT_STATE.BUFFERING ? 'buffering' : 'paused';
      return drop(status);
    }
    if (!Number.isFinite(s.songTime) || !Number.isFinite(s.ctxTime) || !(s.rate > 0)) {
      this.restart(s);
      return drop(this.stickyStatus ?? 'playing', { warmingUp: true });
    }
    if (this.runStart === null || s.rate !== this.lastRate) {
      this.restart(s);
      return drop(this.stickyStatus ?? 'playing', { warmingUp: true });
    }

    const last = this.history[this.history.length - 1];
    const dCtx = s.ctxTime - last.ctx;
    if (dCtx < 0) {
      // Context clock went backwards: should not happen; start over.
      this.restart(s);
      return drop(this.stickyStatus ?? 'playing', { warmingUp: true });
    }
    const jump = s.songTime - last.song - s.rate * dCtx;
    if (Math.abs(jump) > o.jumpSec) {
      this.restart(s);
      return drop(this.stickyStatus ?? 'playing', { discontinuity: true, warmingUp: true });
    }

    this.history.push({ ctx: s.ctxTime, song: s.songTime });
    // Keep just enough history: the newest point at or before (now - windowSec), and everything after.
    const cutoff = s.ctxTime - o.windowSec;
    let firstKeep = 0;
    while (firstKeep + 1 < this.history.length && this.history[firstKeep + 1].ctx <= cutoff) firstKeep++;
    if (firstKeep > 0) this.history.splice(0, firstKeep);

    const ref = this.history[0];
    const span = s.ctxTime - ref.ctx;
    if (span < o.minSpanSec) return drop(this.stickyStatus ?? 'playing', { warmingUp: true });

    const measured = (s.songTime - ref.song) / span;
    if (Math.abs(measured / s.rate - 1) > o.tolerance) {
      this.restart(s);
      this.stickyStatus = 'ad-or-stalled';
      return drop('ad-or-stalled', { suspect: true });
    }
    if (s.ctxTime - this.runStart < o.warmupSec) return drop(this.stickyStatus ?? 'playing', { warmingUp: true });

    this.stickyStatus = null;
    this._status = 'playing';
    return { accept: true, status: 'playing', discontinuity: false, suspect: false, warmingUp: false };
  }

  private restart(s: GateSample): void {
    this.runStart = s.ctxTime;
    this.history = [{ ctx: s.ctxTime, song: s.songTime }];
    this.lastRate = s.rate;
  }
}
