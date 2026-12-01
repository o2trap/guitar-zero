/**
 * Stage 4 transports built on an HTMLAudioElement.
 *
 * - MediaElementTransport: plays a Blob/URL through an <audio> element with `preservesPitch`
 *   (+ webkit/moz prefixes) so 50–95% practice speed keeps the original pitch. Song time is
 *   interpolated with performance.now() between the element's coarse `currentTime` updates and
 *   corrected for output latency (see `now()`).
 * - DualRateTransport: what FILE songs use. BufferTransport (Web Audio, sample-accurate count-in,
 *   same AudioContext as the mic) at 100%; below 100% it hands over to a MediaElementTransport so
 *   the pitch stays put. Also switches between the original audio and the backing track
 *   ("guitar removed") at the current position.
 * - SyncedVideoTransport: what YouTube songs with a backing track use. The muted YouTube embed is
 *   only the picture; the backing audio (a MediaElementTransport) is the master clock. The video
 *   follows: it is seeked whenever it drifts more than 50 ms from the audio, and after seeks,
 *   pauses and rate changes. If the video stalls (buffering, an ad) for more than 1 s the audio
 *   pauses and the transport reports `stalled`, so the engine shows "Waiting for YouTube…" and
 *   counts back in once the video plays again.
 *
 * Every time here is SONG time (seconds into the original recording).
 */
import type { PlayTrack } from '../../types';
import { MAX_RATE, MIN_RATE, practiceRates, snapRate } from './rates';
import { StallDetector, YT_STATE, type Transport, type VideoClockLike, type VideoPlayerLike } from './transport';

// ---------------------------------------------------------------------------
// Shared

/** A transport that can switch between the original audio and the backing track. */
export interface TrackSwitchable {
  /** Which audio is audible. */
  readonly track: PlayTrack;
  /** True when a backing track is available (otherwise `setTrack` is a no-op). */
  readonly hasBacking: boolean;
  setTrack(t: PlayTrack): void;
}

export function isTrackSwitchable(t: unknown): t is Transport & TrackSwitchable {
  return !!t && typeof (t as TrackSwitchable).setTrack === 'function' && typeof (t as TrackSwitchable).hasBacking === 'boolean';
}

function clampRate(r: number): number {
  return Math.min(MAX_RATE, Math.max(MIN_RATE, Math.round((Number.isFinite(r) ? r : 1) * 100) / 100));
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1));

// ---------------------------------------------------------------------------
// MediaElementTransport

/** The parts of HTMLMediaElement this file uses (fakes implement it in tests). */
export interface MediaElementLike {
  currentTime: number;
  playbackRate: number;
  defaultPlaybackRate?: number;
  volume: number;
  muted: boolean;
  readonly paused: boolean;
  readonly duration: number;
  readonly ended?: boolean;
  preservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
  mozPreservesPitch?: boolean;
  play(): Promise<void> | void;
  pause(): void;
  addEventListener(type: string, cb: () => void): void;
  removeEventListener(type: string, cb: () => void): void;
  removeAttribute?(name: string): void;
  load?(): void;
}

export interface MediaTransportOptions {
  /** Wall clock in ms. Default performance.now(). */
  wall?: () => number;
  /**
   * Seconds between the element's position and what the player hears (output latency). Read live.
   * Default 0. PlaySession passes the shared AudioContext's outputLatency + baseLatency (same
   * output device), which is a close estimate for Chromium's media pipeline.
   */
  latencySec?: () => number;
  /** Song length; default the element's duration. */
  duration?: number;
  volume?: number;
  /** Re-anchor the interpolated clock when it is this far (s) from a fresh `currentTime`. Default 0.05. */
  driftSec?: number;
  /** Max correction per wall second for smaller differences. Default 0.03. */
  maxSlewPerSec?: number;
  /** The element must report `waiting` this long (ms) before it counts as stalled. Default 300. */
  stallMs?: number;
  /** Timer used for the count-in pre-roll (tests pass a fake). Returns a cancel function. */
  setTimer?: (cb: () => void, ms: number) => () => void;
  /** `play()` was refused (autoplay policy, decode error…). */
  onPlayError?: (err: unknown) => void;
  /** AudioContext the mic may share (see Transport.clockContext). Default null. */
  clockContext?: { readonly currentTime: number } | null;
  /** Called once from dispose() (e.g. revoke the object URL). */
  onDispose?: () => void;
}

/** The element must move this far (s) past the start point before the clock follows it. */
const MEDIA_START_EPS = 0.001;

/** Set `preservesPitch` and its prefixed forms; returns whether the element supports any. */
export function enablePreservesPitch(el: MediaElementLike): boolean {
  const supported = 'preservesPitch' in el || 'webkitPreservesPitch' in el || 'mozPreservesPitch' in el;
  el.preservesPitch = true;
  el.webkitPreservesPitch = true;
  el.mozPreservesPitch = true;
  return supported;
}

export class MediaElementTransport implements Transport {
  private readonly el: MediaElementLike;
  private readonly wall: () => number;
  private readonly latency: () => number;
  private readonly driftSec: number;
  private readonly maxSlew: number;
  private readonly stallMs: number;
  private readonly setTimer: (cb: () => void, ms: number) => () => void;
  private readonly o: MediaTransportOptions;
  private readonly endedCbs = new Set<() => void>();
  private readonly offs: (() => void)[] = [];
  private _rate = 1;
  private running = false;
  /** Audio position while not running. */
  private pos = 0;
  /** Count-in pre-roll: negative song time `play()` was asked for, and when. */
  private prerollFrom: number | null = null;
  private prerollWall = 0;
  private cancelTimer: (() => void) | null = null;
  private startPos = 0;
  private rawAtKick = Number.NaN;
  private anchored = false;
  private anchorMedia = 0;
  private anchorWall = 0;
  private lastRaw = Number.NaN;
  private lastFreshWall = 0;
  private waitingSince = 0;
  private ended = false;
  private disposed = false;
  private _resyncs = 0;
  readonly rates = null;
  readonly leadIn = true;
  readonly pitchPreserved: boolean;
  readonly clockContext: { readonly currentTime: number } | null;

  constructor(el: MediaElementLike, opts: MediaTransportOptions = {}) {
    this.el = el;
    this.o = opts;
    this.wall = opts.wall ?? (() => performance.now());
    this.latency = opts.latencySec ?? (() => 0);
    this.driftSec = opts.driftSec ?? 0.05;
    this.maxSlew = opts.maxSlewPerSec ?? 0.03;
    this.stallMs = opts.stallMs ?? 300;
    this.setTimer =
      opts.setTimer ??
      ((cb, ms) => {
        const id = setTimeout(cb, ms);
        return () => clearTimeout(id);
      });
    this.clockContext = opts.clockContext ?? null;
    this.pitchPreserved = enablePreservesPitch(el);
    el.playbackRate = 1;
    if ('defaultPlaybackRate' in el) el.defaultPlaybackRate = 1;
    el.volume = clamp01(opts.volume ?? 1);
    this.listen('waiting', () => {
      if (this.running && !this.waitingSince) this.waitingSince = this.wall();
    });
    this.listen('playing', () => {
      this.waitingSince = 0;
      // Resume after buffering: follow the element from where it really is.
      if (this.running && this.anchored) this.anchor(this.el.currentTime, this.wall());
    });
    this.listen('ended', () => {
      if (!this.running || this.ended) return;
      this.ended = true;
      for (const cb of [...this.endedCbs]) cb();
    });
  }

  private listen(type: string, cb: () => void): void {
    this.el.addEventListener(type, cb);
    this.offs.push(() => this.el.removeEventListener(type, cb));
  }

  get duration(): number {
    if (this.o.duration && this.o.duration > 0) return this.o.duration;
    const d = this.el.duration;
    return Number.isFinite(d) && d > 0 ? d : 0;
  }

  get rate(): number {
    return this._rate;
  }

  /** Times the clock had to jump to the element's position (diagnostics). */
  get resyncs(): number {
    return this._resyncs;
  }

  get stalled(): boolean {
    return this.running && this.anchored && !this.ended && this.waitingSince > 0 && this.wall() - this.waitingSince > this.stallMs;
  }

  /** `raw`: the element reading this anchor corresponds to (only a later, different reading is "fresh"). */
  private anchor(media: number, wall: number, raw = media): void {
    this.anchorMedia = media;
    this.anchorWall = wall;
    this.lastRaw = raw;
    this.lastFreshWall = wall;
  }

  /** Where the element's audio is now (no latency compensation). */
  private audioPos(w: number): number {
    if (!this.running) return this.pos;
    if (this.prerollFrom !== null) {
      const t = this.prerollFrom + ((w - this.prerollWall) / 1000) * this._rate;
      if (t < 0) return t;
      this.endPreroll();
      return 0;
    }
    const raw = this.el.currentTime;
    if (!this.anchored) {
      // Hold at the start point until the element really moves (play() takes a moment).
      if (this.ended || (Number.isFinite(raw) && raw > this.startPos + MEDIA_START_EPS && raw !== this.rawAtKick)) {
        this.anchored = true;
        this.anchor(this.ended ? this.startPos : raw, w);
      } else return this.startPos;
    }
    if (this.waitingSince && !this.ended) {
      // Buffering: hold where the element is.
      this.anchor(raw, w);
      return raw;
    }
    let t = this.anchorMedia + ((w - this.anchorWall) / 1000) * this._rate;
    if (!this.ended && Number.isFinite(raw) && raw !== this.lastRaw) {
      // A fresh reading: jump if far off, else slew towards it.
      const diff = raw - t;
      if (Math.abs(diff) > this.driftSec) {
        this.anchor(raw, w);
        this._resyncs++;
        t = raw;
      } else {
        const max = (this.maxSlew * Math.max(0, w - this.lastFreshWall)) / 1000;
        const c = Math.max(-max, Math.min(max, diff));
        this.anchorMedia += c;
        t += c;
        this.lastRaw = raw;
        this.lastFreshWall = w;
      }
    }
    // Past the end the element stops, but the song clock keeps running (the engine ends the run).
    return t;
  }

  now(): number {
    if (!this.running) return this.pos;
    const w = this.wall();
    const lat = Math.max(0, Number(this.latency()) || 0);
    return this.audioPos(w) - lat * this._rate;
  }

  private endPreroll(): void {
    this.prerollFrom = null;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.startPos = 0;
    this.kick();
  }

  private kick(): void {
    if (this.disposed) return;
    this.el.playbackRate = this._rate;
    enablePreservesPitch(this.el);
    this.rawAtKick = this.el.currentTime;
    try {
      const p = this.el.play();
      if (p && typeof (p as Promise<void>).catch === 'function') (p as Promise<void>).catch((err: unknown) => this.o.onPlayError?.(err));
    } catch (err) {
      this.o.onPlayError?.(err);
    }
  }

  private setElementTime(t: number): void {
    try {
      this.el.currentTime = Math.max(0, t);
    } catch {
      /* not seekable yet (no metadata): play() starts from 0 */
    }
  }

  play(at: number = this.pos): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.prerollFrom = null;
    this.anchored = false;
    this.waitingSince = 0;
    this.ended = false;
    this.lastRaw = Number.NaN;
    this.running = true;
    const w = this.wall();
    if (at < 0) {
      // Count-in: a silent pre-roll on the wall clock, then the element starts at 0.
      this.el.pause();
      this.setElementTime(0);
      this.startPos = 0;
      this.prerollFrom = at;
      this.prerollWall = w;
      this.cancelTimer = this.setTimer(() => {
        if (this.running && this.prerollFrom !== null) this.audioPos(this.wall());
      }, (-at / this._rate) * 1000);
      return;
    }
    this.startPos = at;
    const dur = this.duration;
    if (dur > 0 && at >= dur) {
      // Nothing left to play: run the clock only.
      this.el.pause();
      this.ended = true;
      this.anchored = true;
      this.anchor(at, w);
      return;
    }
    this.setElementTime(at);
    this.kick();
  }

  pause(): void {
    if (this.running) this.pos = this.audioPos(this.wall());
    this.running = false;
    this.prerollFrom = null;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.el.pause();
  }

  seek(t: number): void {
    if (this.running) this.play(t);
    else {
      this.pos = t;
      this.setElementTime(t);
    }
  }

  setRate(r: number): number {
    const s = clampRate(r);
    if (s === this._rate) return s;
    const w = this.wall();
    if (this.running && this.prerollFrom !== null) {
      const t = this.audioPos(w);
      this._rate = s;
      if (t < 0) {
        this.play(t);
        return s;
      }
    } else if (this.running && this.anchored) {
      this.anchor(this.audioPos(w), w, this.el.currentTime);
    }
    this._rate = s;
    this.el.playbackRate = s;
    enablePreservesPitch(this.el);
    return s;
  }

  onEnded(cb: () => void): () => void {
    this.endedCbs.add(cb);
    return () => this.endedCbs.delete(cb);
  }

  setVolume(v: number): void {
    this.el.volume = clamp01(v);
  }

  setMuted(m: boolean): void {
    this.el.muted = m;
  }

  dispose(): void {
    if (this.disposed) return;
    this.pause();
    this.disposed = true;
    this.endedCbs.clear();
    this.offs.forEach((f) => f());
    try {
      this.el.removeAttribute?.('src');
      this.el.load?.();
    } catch {
      /* ignore */
    }
    this.o.onDispose?.();
  }
}

/** Build a MediaElementTransport for a Blob (owns the object URL and the element). */
export function mediaTransportForBlob(blob: Blob, opts: MediaTransportOptions = {}): MediaElementTransport {
  const url = URL.createObjectURL(blob);
  const el = new Audio();
  el.preload = 'auto';
  el.src = url;
  return new MediaElementTransport(el as unknown as MediaElementLike, {
    ...opts,
    onDispose: () => {
      URL.revokeObjectURL(url);
      opts.onDispose?.();
    },
  });
}

// ---------------------------------------------------------------------------
// DualRateTransport (file songs)

/** 'exact' = BufferTransport (Web Audio); 'stretch' = MediaElementTransport (pitch-preserving). */
export type EngineKind = 'exact' | 'stretch';

/**
 * File songs. Picks, for the current (rate, track):
 *  - rate 100% → the 'exact' transport (Web Audio buffer: sample-accurate count-in, mic on the same
 *    clock);
 *  - rate < 100% → the 'stretch' transport (media element with preservesPitch), when it exists
 *    (no Blob → stays exact and the pitch drops, as before stage 4).
 * Switching hands over at the current song time and keeps the playing/paused state.
 */
export class DualRateTransport implements Transport, TrackSwitchable {
  private readonly make: (kind: EngineKind, track: PlayTrack) => Transport | null;
  private readonly made = new Map<string, Transport | null>();
  private readonly endedCbs = new Set<() => void>();
  private readonly unsubs: (() => void)[] = [];
  private cur: Transport;
  private curKey: string;
  private running = false;
  private _rate = 1;
  private _track: PlayTrack;
  private vol: number;
  readonly hasBacking: boolean;
  readonly leadIn = true;
  readonly rates = null;

  constructor(make: (kind: EngineKind, track: PlayTrack) => Transport | null, opts: { hasBacking: boolean; track?: PlayTrack; volume?: number }) {
    this.make = make;
    this.hasBacking = opts.hasBacking;
    this._track = opts.hasBacking ? (opts.track ?? 'backing') : 'original';
    this.vol = opts.volume ?? 1;
    const first = this.pick(1, this._track) ?? this.pick(1, 'original');
    if (!first) throw new Error('No playable audio for this song.');
    this.cur = first.t;
    this.curKey = first.key;
    // Warm up the pitch-preserving element now (it loads its metadata), so the first switch to a
    // slower speed doesn't wait for it.
    this.get('stretch', this._track);
  }

  private get(kind: EngineKind, track: PlayTrack): Transport | null {
    const key = `${kind}:${track}`;
    if (!this.made.has(key)) {
      const t = this.make(kind, track);
      this.made.set(key, t);
      if (t) {
        t.setVolume(this.vol);
        this.unsubs.push(
          t.onEnded(() => {
            if (this.cur === t) for (const cb of [...this.endedCbs]) cb();
          }),
        );
      }
    }
    return this.made.get(key) ?? null;
  }

  private pick(rate: number, track: PlayTrack): { t: Transport; key: string } | null {
    const order: EngineKind[] = rate < 1 - 1e-9 ? ['stretch', 'exact'] : ['exact', 'stretch'];
    for (const k of order) {
      const t = this.get(k, track);
      if (t) return { t, key: `${k}:${track}` };
    }
    return null;
  }

  /** Which engine is playing (diagnostics / tests). */
  get engine(): EngineKind {
    return this.curKey.startsWith('stretch') ? 'stretch' : 'exact';
  }

  get track(): PlayTrack {
    return this._track;
  }

  get clockContext(): { readonly currentTime: number } | null {
    const exact = this.made.get('exact:original') ?? this.made.get('exact:backing');
    return exact?.clockContext ?? this.cur.clockContext ?? null;
  }

  get pitchPreserved(): boolean {
    const s = this.get('stretch', this._track);
    return !!s && s.pitchPreserved;
  }

  get duration(): number {
    return this.cur.duration;
  }

  get rate(): number {
    return this._rate;
  }

  get stalled(): boolean {
    return this.cur.stalled;
  }

  now(): number {
    return this.cur.now();
  }

  play(at?: number): void {
    this.running = true;
    this.cur.play(at);
  }

  pause(): void {
    this.running = false;
    this.cur.pause();
  }

  seek(t: number): void {
    this.cur.seek(t);
  }

  private switchTo(next: { t: Transport; key: string }): void {
    if (next.key === this.curKey) {
      next.t.setRate(this._rate);
      return;
    }
    const t = this.cur.now();
    this.cur.pause();
    next.t.setRate(this._rate);
    if (this.running) next.t.play(t);
    else next.t.seek(t);
    this.cur = next.t;
    this.curKey = next.key;
  }

  setRate(r: number): number {
    const s = clampRate(r);
    this._rate = s;
    const next = this.pick(s, this._track);
    if (next) this.switchTo(next);
    return s;
  }

  setTrack(track: PlayTrack): void {
    if (track === this._track || (track === 'backing' && !this.hasBacking)) return;
    const next = this.pick(this._rate, track);
    if (!next) return;
    this._track = track;
    this.switchTo(next);
  }

  onEnded(cb: () => void): () => void {
    this.endedCbs.add(cb);
    return () => this.endedCbs.delete(cb);
  }

  setVolume(v: number): void {
    this.vol = v;
    for (const t of this.made.values()) t?.setVolume(v);
  }

  dispose(): void {
    this.unsubs.forEach((f) => f());
    this.endedCbs.clear();
    for (const t of this.made.values()) t?.dispose();
    this.made.clear();
  }
}

// ---------------------------------------------------------------------------
// SyncedVideoTransport (YouTube + backing)

/** The audio side of a SyncedVideoTransport: a Transport that can also be muted. */
export interface AudioMaster extends Transport {
  setMuted(m: boolean): void;
}

/** The YouTube player calls this file needs (`src/youtube/ytApi` YtPlayer satisfies it). */
export interface SyncedPlayerLike extends VideoPlayerLike {
  mute?(): void;
  unMute?(): void;
}

export interface SyncedVideoOptions {
  /** Wall clock in ms. Default performance.now(). */
  wall?: () => number;
  /** Seek the video when |video − audio| exceeds this (s). Default 0.05. */
  driftSec?: number;
  /** A video stall longer than this (ms) pauses the audio and reports `stalled`. Default 1000. */
  stallWaitMs?: number;
  /** A video that hasn't started this long (ms) after play() (pre-roll ad…) reports `stalled`. Default 3000. */
  startWaitMs?: number;
  /** After a seek/resync, ignore drift for this long (ms) while the video lands. Default 700. */
  cooldownMs?: number;
  /** Smoothed video time (VideoClock). Default the raw `player.getCurrentTime()`. */
  videoClock?: VideoClockLike;
  /** Song length; default the player's duration. */
  duration?: number;
  track?: PlayTrack;
  volume?: number;
}

/** `recovered`: the video moves again after `waiting`; audio still paused until the engine counts back in. */
export type SyncPhase = 'idle' | 'starting' | 'playing' | 'waiting' | 'recovered';

export interface SyncSnapshot {
  phase: SyncPhase;
  /** Last measured video − audio (s), NaN before the first measurement. */
  drift: number;
  /** Video seeks made to follow the audio. */
  resyncs: number;
  /** Seconds the video is seeked ahead of the audio to make up for seek time (adapts). */
  seekLead: number;
}

const VIDEO_START_EPS = 0.05;

/**
 * Muted YouTube video (picture only) + backing audio (master clock).
 *
 * Sync state machine (`sync()` runs on every `now()` / `stalled` read, i.e. every frame):
 *  - idle: paused.
 *  - starting (after play(at)): video seeked to `at` and playing, audio paused at `at`; the song
 *    clock holds at `at`. Once the video really moves, the audio starts at the video's position →
 *    playing. Still not moving after `startWaitMs` (a pre-roll ad) → `stalled`.
 *  - playing: audio = clock. Each frame: video PAUSED unexpectedly → playVideo(); video frozen or
 *    buffering (StallDetector) for > `stallWaitMs` → audio paused → waiting; otherwise, outside the
 *    post-seek cooldown, |video − audio| > 50 ms → seek the video to audio + seekLead.
 *  - waiting: audio paused, video left playing so the ad / buffering can finish; `stalled` is true
 *    until the video moves again (→ recovered, audio still paused). The engine then pauses, counts
 *    in and calls play(frozen time).
 * Rate changes snap to the video's rates and apply the same value to both sides.
 */
export class SyncedVideoTransport implements Transport, TrackSwitchable {
  private readonly player: SyncedPlayerLike;
  private readonly audio: AudioMaster;
  private readonly wall: () => number;
  private readonly driftSec: number;
  private readonly stallWaitMs: number;
  private readonly startWaitMs: number;
  private readonly cooldownMs: number;
  private readonly videoClock: VideoClockLike | null;
  private readonly fallbackDuration: number;
  private readonly det = new StallDetector(250);
  private readonly endedCbs = new Set<() => void>();
  private readonly offAudioEnded: () => void;
  private phase: SyncPhase = 'idle';
  private startAt = 0;
  private startWall = 0;
  private cooldownUntil = 0;
  private videoStallSince = 0;
  private waitFrom = 0;
  private lastPlayRetry = 0;
  private lastDrift = Number.NaN;
  private lastRaw = Number.NaN;
  private lastRawChange = 0;
  private _resyncs = 0;
  private seekLead = 0;
  private pendingLeadCheck = false;
  private _rate = 1;
  private _track: PlayTrack;
  private vol: number;
  private disposed = false;
  readonly hasBacking = true;
  readonly leadIn = false;
  readonly clockContext = null;

  constructor(player: SyncedPlayerLike, audio: AudioMaster, opts: SyncedVideoOptions = {}) {
    this.player = player;
    this.audio = audio;
    this.wall = opts.wall ?? (() => performance.now());
    this.driftSec = opts.driftSec ?? 0.05;
    this.stallWaitMs = opts.stallWaitMs ?? 1000;
    this.startWaitMs = opts.startWaitMs ?? 3000;
    this.cooldownMs = opts.cooldownMs ?? 700;
    this.videoClock = opts.videoClock ?? null;
    this.fallbackDuration = opts.duration ?? 0;
    this.vol = clamp01(opts.volume ?? 1);
    this._track = opts.track ?? 'backing';
    this.offAudioEnded = audio.onEnded(() => {
      if (this.disposed) return;
      this.phase = 'idle';
      try {
        this.player.pauseVideo();
      } catch {
        /* player gone */
      }
      for (const cb of [...this.endedCbs]) cb();
    });
    this.applyTrack();
  }

  get duration(): number {
    if (this.fallbackDuration > 0) return this.fallbackDuration;
    const a = this.audio.duration;
    if (a > 0) return a;
    const d = this.player.getDuration();
    return Number.isFinite(d) && d > 0 ? d : 0;
  }

  get rate(): number {
    return this._rate;
  }

  get rates(): readonly number[] {
    const list = practiceRates(this.safeRates());
    return list.length ? list : [1];
  }

  get pitchPreserved(): boolean {
    return this.audio.pitchPreserved;
  }

  get track(): PlayTrack {
    return this._track;
  }

  get snapshot(): SyncSnapshot {
    return { phase: this.phase, drift: this.lastDrift, resyncs: this._resyncs, seekLead: this.seekLead };
  }

  get stalled(): boolean {
    this.sync();
    if (this.audio.stalled) return true;
    if (this.phase === 'waiting') return true;
    return this.phase === 'starting' && this.wall() - this.startWall > this.startWaitMs;
  }

  now(): number {
    this.sync();
    return this.phase === 'starting' ? this.startAt : this.audio.now();
  }

  private videoTime(): number {
    return this.videoClock ? this.videoClock.now() : this.player.getCurrentTime();
  }

  private seekVideo(t: number): void {
    this.player.seekTo(Math.max(0, t));
    this.videoClock?.invalidate?.();
    this.cooldownUntil = this.wall() + this.cooldownMs;
  }

  /** Advance the state machine. Public for tests; called from now()/stalled. */
  sync(): void {
    if (this.disposed) return;
    const w = this.wall();
    const raw = this.player.getCurrentTime();
    const state = this.player.getPlayerState();
    const frozen = this.det.sample(raw, state, w);
    if (raw !== this.lastRaw) {
      this.lastRaw = raw;
      this.lastRawChange = w;
    }

    switch (this.phase) {
      case 'idle':
        return;
      case 'starting': {
        // (Within 2 s: a reading from before our seek landed doesn't count.)
        if (state === YT_STATE.PLAYING && raw > this.startAt + VIDEO_START_EPS && raw < this.startAt + 2 && !frozen) {
          // The video really runs: start the master clock where the picture is.
          this.phase = 'playing';
          this.audio.play(raw);
          this.cooldownUntil = w + this.cooldownMs;
          this.videoStallSince = 0;
        } else if ((state === YT_STATE.PAUSED || state === YT_STATE.CUED) && w - this.lastPlayRetry > 500) {
          this.lastPlayRetry = w;
          this.player.playVideo();
        }
        return;
      }
      case 'waiting': {
        // Wait until the video moves again past where we froze.
        if (state === YT_STATE.PLAYING && !frozen && raw > this.waitFrom + VIDEO_START_EPS) {
          this.phase = 'recovered';
          this.videoStallSince = 0;
          // Audio stays paused here: the engine (seeing stalled = false) pauses and counts back in.
        }
        return;
      }
      case 'recovered':
        return;
      case 'playing': {
        if (state === YT_STATE.ENDED) return; // the backing finishes the song
        if (state === YT_STATE.PAUSED || state === YT_STATE.CUED) {
          if (w - this.lastPlayRetry > 500) {
            this.lastPlayRetry = w;
            this.player.playVideo();
          }
          return;
        }
        if (frozen) {
          if (!this.videoStallSince) this.videoStallSince = w;
          else if (w - this.videoStallSince > this.stallWaitMs) {
            this.audio.pause();
            this.phase = 'waiting';
            this.waitFrom = raw;
          }
          return;
        }
        this.videoStallSince = 0;
        // Don't chase a picture that has stopped for a moment (the stall check above decides).
        if (w < this.cooldownUntil || w - this.lastRawChange > 100) return;
        const a = this.audio.now();
        const drift = this.videoTime() - a;
        this.lastDrift = drift;
        if (this.pendingLeadCheck) {
          // Learn how far ahead to seek: a seek lands late by roughly the time it takes.
          this.pendingLeadCheck = false;
          if (Math.abs(drift) < 0.5) this.seekLead = Math.min(0.4, Math.max(0, this.seekLead - drift * 0.8));
        }
        if (Math.abs(drift) > this.driftSec) {
          this._resyncs++;
          this.pendingLeadCheck = true;
          this.seekVideo(a + this.seekLead);
        }
        return;
      }
    }
  }

  play(at?: number): void {
    const t = at ?? this.audio.now();
    const w = this.wall();
    this.startAt = Math.max(0, t);
    this.startWall = w;
    this.lastPlayRetry = w;
    this.videoStallSince = 0;
    this.audio.pause();
    this.audio.seek(this.startAt);
    if (Math.abs(this.player.getCurrentTime() - this.startAt) > VIDEO_START_EPS) this.seekVideo(this.startAt);
    this.phase = 'starting';
    this.player.playVideo();
  }

  pause(): void {
    this.phase = 'idle';
    this.audio.pause();
    this.player.pauseVideo();
  }

  seek(t: number): void {
    const s = Math.max(0, t);
    // The audio jumps at once; the video needs a moment to land, so aim it a little ahead.
    this.seekVideo(this.phase === 'playing' ? s + this.seekLead : s);
    this.videoStallSince = 0;
    if (this.phase === 'starting') {
      this.startAt = s;
      this.audio.seek(s);
    } else this.audio.seek(s);
  }

  setRate(r: number): number {
    const snapped = snapRate(r, this.safeRates());
    if (snapped !== this._rate) {
      this._rate = snapped;
      this.player.setPlaybackRate(snapped);
      this.audio.setRate(snapped);
      this.videoClock?.invalidate?.();
      this.cooldownUntil = this.wall() + this.cooldownMs;
    }
    return snapped;
  }

  setTrack(t: PlayTrack): void {
    if (t === this._track) return;
    this._track = t;
    this.applyTrack();
  }

  private applyTrack(): void {
    if (this._track === 'backing') {
      this.audio.setMuted(false);
      this.audio.setVolume(this.vol);
      this.player.mute?.();
    } else {
      // The backing keeps running muted: it stays the clock, the embed's sound is synced to it.
      this.audio.setMuted(true);
      this.player.unMute?.();
      this.player.setVolume?.(Math.round(this.vol * 100));
    }
  }

  onEnded(cb: () => void): () => void {
    this.endedCbs.add(cb);
    return () => this.endedCbs.delete(cb);
  }

  setVolume(v: number): void {
    this.vol = clamp01(v);
    this.audio.setVolume(this.vol);
    if (this._track === 'original') this.player.setVolume?.(Math.round(this.vol * 100));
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
    this.phase = 'idle';
    this.offAudioEnded();
    this.endedCbs.clear();
    this.audio.dispose();
    try {
      this.player.pauseVideo();
    } catch {
      /* gone */
    }
    this.videoClock?.dispose?.();
    try {
      this.player.destroy?.();
    } catch {
      /* ignore */
    }
  }
}
