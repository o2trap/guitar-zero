/**
 * Test-only simulation of a YouTube player + tab capture pipeline, driven by a simulated
 * AudioContext clock. Not imported by app code.
 *
 * - The player's song position is piecewise linear in context time (pieces: content playing at a
 *   rate, an ad with frozen song time but state PLAYING, buffering, paused, ended).
 * - The recorder emits blocks of `blockFrames` samples; each sample at context time t carries the
 *   audio the player emitted at t - latency (capture latency), so song time sampled when a block
 *   arrives is ahead of the audio in it. Blocks arrive with a random delivery delay and
 *   `getCurrentTime()` has random jitter.
 * - Scripted events fire when the content first reaches a song time (`onSongReach`).
 */
import type { Recorder, RecorderBlock } from './recorder';
import { YT_STATE, type YtError, type YtPlayer } from './ytApi';
import { rng } from '../analysis/testSynth';

type Kind = 'content' | 'ad' | 'silence';

interface Piece {
  ctx: number;
  song: number;
  /** Song seconds per context second (0 = frozen). */
  rate: number;
  kind: Kind;
  state: number;
}

export interface SimOptions {
  duration: number;
  sampleRate?: number;
  blockFrames?: number;
  /** True capture latency (context seconds). */
  latency?: number;
  /** Max random delay between a block's end and its arrival on the "main thread" (s). */
  maxArrivalDelay?: number;
  /** +- jitter on getCurrentTime (song s). */
  timeJitter?: number;
  availableRates?: number[];
  /** Audio emitted while content plays, as a function of song position. */
  content: (songPos: number) => number;
  /** Audio emitted during ads, as a function of context time. */
  ad?: (ctxTime: number) => number;
  /**
   * Emulate the IFrame API extrapolating getCurrentTime() while it believes the video plays: during
   * an ad the reported time keeps advancing (at the playback rate) for up to this many song seconds
   * before freezing. Default 0.
   */
  adExtrapolationCap?: number;
  /** Audio emitted while silent (paused, buffering, before start, after end). */
  silence?: number;
  seed?: number;
}

export class SimWorld implements YtPlayer {
  readonly videoId = 'abcdefghijk';
  readonly sampleRate: number;
  readonly blockFrames: number;
  readonly latency: number;
  readonly duration: number;
  /** Current context time (= arrival time of the latest block). */
  ctx = 0;
  private blockEnd = 0;
  private playbackRate = 1;
  private readonly pieces: Piece[] = [{ ctx: 0, song: 0, rate: 0, kind: 'silence', state: YT_STATE.CUED }];
  private readonly triggers: Array<{ song: number; fired: boolean; action: (w: SimWorld) => void }> = [];
  private readonly scheduled: Array<{ ctx: number; done: boolean; action: (w: SimWorld) => void }> = [];
  private readonly rand: () => number;
  private readonly opts: SimOptions;
  /** Log of commands the scan issued, for assertions. */
  readonly commands: string[] = [];
  private stateCbs = new Set<(s: number) => void>();

  constructor(opts: SimOptions) {
    this.opts = opts;
    this.sampleRate = opts.sampleRate ?? 48000;
    this.blockFrames = opts.blockFrames ?? 4096;
    this.latency = opts.latency ?? 0.1;
    this.duration = opts.duration;
    this.rand = rng(opts.seed ?? 42);
  }

  /* ------------------------------ scripting ------------------------------ */

  onSongReach(song: number, action: (w: SimWorld) => void): this {
    this.triggers.push({ song, fired: false, action });
    return this;
  }

  at(ctx: number, action: (w: SimWorld) => void): void {
    this.scheduled.push({ ctx, done: false, action });
  }

  /** Ad: state stays PLAYING, song time frozen, ad audio, for `seconds` of context time. */
  ad(seconds: number): void {
    const pos = this.position();
    this.push({ ctx: this.ctx, song: pos, rate: 0, kind: 'ad', state: YT_STATE.PLAYING });
    this.at(this.ctx + seconds, (w) => w.push({ ctx: w.ctx, song: pos, rate: w.playbackRate, kind: 'content', state: YT_STATE.PLAYING }));
  }

  /** Buffering stall: state BUFFERING, frozen, silent. */
  buffer(seconds: number): void {
    const pos = this.position();
    this.push({ ctx: this.ctx, song: pos, rate: 0, kind: 'silence', state: YT_STATE.BUFFERING });
    this.at(this.ctx + seconds, (w) => w.push({ ctx: w.ctx, song: pos, rate: w.playbackRate, kind: 'content', state: YT_STATE.PLAYING }));
  }

  /* ------------------------------ player API ------------------------------ */

  private get cur(): Piece {
    return this.pieces[this.pieces.length - 1];
  }

  private position(at = this.ctx): number {
    const p = this.cur;
    return Math.min(this.duration, p.song + p.rate * (at - p.ctx));
  }

  private push(p: Piece): void {
    const prevState = this.cur.state;
    this.pieces.push(p);
    if (p.state !== prevState) this.stateCbs.forEach((cb) => cb(p.state));
  }

  getCurrentTime(): number {
    const j = this.opts.timeJitter ?? 0;
    let t = this.position();
    const c = this.cur;
    if (c.kind === 'ad') t += Math.min(this.opts.adExtrapolationCap ?? 0, this.playbackRate * (this.ctx - c.ctx));
    return Math.max(0, t + (this.rand() * 2 - 1) * j);
  }
  getPlayerState(): number {
    return this.cur.state;
  }
  setPlaybackRate(rate: number): void {
    this.commands.push(`rate ${rate}`);
    const avail = this.getAvailablePlaybackRates();
    if (!avail.includes(rate)) return;
    this.playbackRate = rate;
    const c = this.cur;
    if (c.kind === 'content') this.push({ ...c, ctx: this.ctx, song: this.position(), rate });
  }
  getPlaybackRate(): number {
    return this.playbackRate;
  }
  getAvailablePlaybackRates(): number[] {
    return this.opts.availableRates ?? [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  }
  playVideo(): void {
    this.commands.push('play');
    const c = this.cur;
    if (c.state === YT_STATE.PLAYING || c.state === YT_STATE.BUFFERING) return;
    const from = c.state === YT_STATE.ENDED ? 0 : this.position();
    this.push({ ctx: this.ctx, song: from, rate: this.playbackRate, kind: 'content', state: YT_STATE.PLAYING });
  }
  pauseVideo(): void {
    this.commands.push('pause');
    const c = this.cur;
    if (c.state === YT_STATE.ENDED) return;
    this.push({ ctx: this.ctx, song: this.position(), rate: 0, kind: 'silence', state: YT_STATE.PAUSED });
  }
  seekTo(t: number): void {
    this.commands.push(`seek ${t.toFixed(3)}`);
    const c = this.cur;
    const song = Math.max(0, Math.min(this.duration, t));
    if (c.kind === 'content') this.push({ ...c, ctx: this.ctx, song });
    else this.push({ ctx: this.ctx, song, rate: 0, kind: 'silence', state: c.state === YT_STATE.ENDED || c.state === YT_STATE.CUED ? YT_STATE.PAUSED : c.state });
  }
  /** A seek made by the user (not logged as a scan command). */
  userSeek(t: number): void {
    const c = this.cur;
    this.push({ ...c, ctx: this.ctx, song: t });
  }
  mute(): void {}
  unMute(): void {}
  isMuted(): boolean {
    return false;
  }
  setVolume(): void {}
  getDuration(): number {
    return this.duration;
  }
  getVideoTitle(): string {
    return 'Simulated song';
  }
  onStateChange(cb: (s: number) => void): () => void {
    this.stateCbs.add(cb);
    return () => this.stateCbs.delete(cb);
  }
  onPlaybackRateChange(): () => void {
    return () => undefined;
  }
  onError(_cb: (e: YtError) => void): () => void {
    return () => undefined;
  }
  destroy(): void {}

  /* ------------------------------ simulation ------------------------------ */

  /** Advance the world to context time T, firing triggers/scheduled actions at their exact times. */
  advanceTo(T: number): void {
    for (;;) {
      let bestT = Infinity;
      let fire: (() => void) | null = null;
      for (const s of this.scheduled) {
        if (!s.done && s.ctx <= T && s.ctx < bestT) {
          bestT = s.ctx;
          fire = () => {
            s.done = true;
            s.action(this);
          };
        }
      }
      const c = this.cur;
      if (c.kind === 'content' && c.rate > 0) {
        for (const tr of this.triggers) {
          if (tr.fired || tr.song < c.song) continue;
          const t = c.ctx + (tr.song - c.song) / c.rate;
          if (t <= T && t < bestT) {
            bestT = t;
            fire = () => {
              tr.fired = true;
              tr.action(this);
            };
          }
        }
        const tEnd = c.ctx + (this.duration - c.song) / c.rate;
        if (tEnd <= T && tEnd < bestT) {
          bestT = tEnd;
          fire = () => this.push({ ctx: this.ctx, song: this.duration, rate: 0, kind: 'silence', state: YT_STATE.ENDED });
        }
      }
      if (!fire) break;
      this.ctx = bestT;
      fire();
    }
    this.ctx = T;
  }

  /** Audio sample emitted by the player at context time t. */
  emitted(t: number): number {
    let lo = 0;
    let hi = this.pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.pieces[mid].ctx <= t) lo = mid;
      else hi = mid - 1;
    }
    const p = this.pieces[lo];
    if (t < p.ctx) return this.opts.silence ?? 0;
    if (p.kind === 'content') return this.opts.content(Math.min(this.duration, p.song + p.rate * (t - p.ctx)));
    if (p.kind === 'ad') return this.opts.ad ? this.opts.ad(t) : 0;
    return this.opts.silence ?? 0;
  }

  /** Produce the next block: advances the world to the block's arrival time. */
  nextBlock(): RecorderBlock & { arrival: number } {
    const n = this.blockFrames;
    const sr = this.sampleRate;
    const start = this.blockEnd;
    this.blockEnd = start + n / sr;
    const arrival = this.blockEnd + this.rand() * (this.opts.maxArrivalDelay ?? 0);
    this.advanceTo(arrival);
    const samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = this.emitted(start + i / sr - this.latency);
    return { samples, endTime: this.blockEnd, arrival };
  }

  /** A recorder factory for `QuickScanDeps.startRecorder`. */
  recorderFactory(): (stream: MediaStream, onBlock: (b: RecorderBlock) => void) => Promise<Recorder> {
    return async (_stream, onBlock) => {
      let stopped = false;
      const loop = async () => {
        await new Promise((r) => setTimeout(r, 0));
        // Safety bound: 30 minutes of simulated time.
        while (!stopped && this.ctx < 1800) {
          const b = this.nextBlock();
          onBlock({ samples: b.samples, endTime: b.endTime });
          await new Promise((r) => setTimeout(r, 0));
        }
      };
      void loop();
      return {
        sampleRate: this.sampleRate,
        currentTime: () => this.ctx,
        stop: async () => {
          stopped = true;
        },
      };
    };
  }
}

/** A TabCapture stand-in for tests. */
export function fakeCapture() {
  return {
    stream: {} as MediaStream,
    audioTrack: {} as MediaStreamTrack,
    localPlaybackSuppressed: true,
    stop() {},
    onEnded() {
      return () => undefined;
    },
    ended: false,
  };
}
