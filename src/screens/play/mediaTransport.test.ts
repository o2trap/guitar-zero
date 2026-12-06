import { describe, expect, it } from 'vitest';
import type { PlayTrack } from '../../types';
import {
  DualRateTransport,
  MediaElementTransport,
  SyncedVideoTransport,
  isTrackSwitchable,
  type AudioMaster,
  type EngineKind,
  type MediaElementLike,
  type SyncedPlayerLike,
} from './mediaTransport';
import { YT_STATE, type Transport } from './transport';

// ---------------------------------------------------------------------------
// fakes

class Wall {
  t = 1000;
  now = () => this.t;
  /** Advance in frame-sized steps, calling `each` after every step. */
  run(ms: number, each?: () => void, step = 16): void {
    for (let e = 0; e < ms; e += step) {
      this.t += Math.min(step, ms - e);
      each?.();
    }
  }
}

/**
 * <audio> stand-in. While playing, the media position advances at playbackRate after a start-up
 * delay; `currentTime` is reported in coarse steps (`granularity` s), like a real element whose
 * position only updates every so often.
 */
class FakeEl implements MediaElementLike {
  private t = 0;
  private from = 0;
  private since = 0;
  private _rate = 1;
  paused = true;
  volume = 1;
  muted = false;
  duration = 100;
  defaultPlaybackRate = 1;
  preservesPitch?: boolean = false;
  declare webkitPreservesPitch?: boolean;
  declare mozPreservesPitch?: boolean;
  startDelayMs = 40;
  granularity = 0.25;
  plays = 0;
  private readonly cbs = new Map<string, Set<() => void>>();
  constructor(private readonly wall: Wall, opts: { pitchProp?: boolean } = {}) {
    if (opts.pitchProp === false) delete this.preservesPitch;
  }
  /** Exact position (what the listener hears, before output latency). */
  exact(): number {
    if (this.paused) return this.t;
    const el = this.wall.t - this.since - this.startDelayMs;
    return Math.min(this.duration, el < 0 ? this.from : this.from + (el / 1000) * this._rate);
  }
  get currentTime(): number {
    const x = this.exact();
    return this.paused ? x : Math.floor(x / this.granularity) * this.granularity;
  }
  set currentTime(v: number) {
    this.t = v;
    if (!this.paused) {
      this.from = v;
      this.since = this.wall.t;
    }
  }
  get playbackRate(): number {
    return this._rate;
  }
  set playbackRate(r: number) {
    if (!this.paused) {
      const x = this.exact();
      this.from = x;
      this.since = this.wall.t - this.startDelayMs;
    }
    this._rate = r;
  }
  get ended(): boolean {
    return !this.paused && this.exact() >= this.duration;
  }
  play(): Promise<void> {
    this.plays++;
    if (this.paused) {
      this.from = this.t;
      this.since = this.wall.t;
      this.paused = false;
    }
    this.emit('playing');
    return Promise.resolve();
  }
  pause(): void {
    if (!this.paused) this.t = this.exact();
    this.paused = true;
  }
  /** Something external moved the media (decoder hiccup…). */
  jump(dt: number): void {
    this.from += dt;
  }
  addEventListener(type: string, cb: () => void): void {
    if (!this.cbs.has(type)) this.cbs.set(type, new Set());
    this.cbs.get(type)!.add(cb);
  }
  removeEventListener(type: string, cb: () => void): void {
    this.cbs.get(type)?.delete(cb);
  }
  emit(type: string): void {
    for (const cb of [...(this.cbs.get(type) ?? [])]) cb();
  }
  listenerCount(): number {
    let n = 0;
    for (const s of this.cbs.values()) n += s.size;
    return n;
  }
}

function fakeTimers() {
  const timers: { at: number; cb: () => void; done: boolean }[] = [];
  return {
    timers,
    set(wall: Wall) {
      return (cb: () => void, ms: number) => {
        const t = { at: wall.t + ms, cb, done: false };
        timers.push(t);
        return () => {
          t.done = true;
        };
      };
    },
    fire(wall: Wall) {
      for (const t of timers) if (!t.done && t.at <= wall.t) {
        t.done = true;
        t.cb();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// MediaElementTransport

describe('MediaElementTransport', () => {
  it('sets preservesPitch (and the webkit/moz prefixes) and reports pitch preservation', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    const t = new MediaElementTransport(el, { wall: w.now });
    expect(el.preservesPitch).toBe(true);
    expect(el.webkitPreservesPitch).toBe(true);
    expect(el.mozPreservesPitch).toBe(true);
    expect(t.pitchPreserved).toBe(true);
    expect(t.rates).toBeNull();
    expect(t.leadIn).toBe(true);
    const bare = new FakeEl(w, { pitchProp: false });
    expect(new MediaElementTransport(bare, { wall: w.now }).pitchPreserved).toBe(false);
  });

  it('holds at the start point until the element moves, then interpolates between coarse updates', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    const t = new MediaElementTransport(el, { wall: w.now });
    t.play(10);
    expect(t.now()).toBe(10);
    w.run(30, () => expect(t.now()).toBe(10)); // start-up delay: the clock waits
    let worst = 0;
    w.run(20000, () => {
      const v = t.now();
      if (w.t > 1000 + 600) worst = Math.max(worst, Math.abs(v - el.exact()));
    });
    // currentTime only moves in 250 ms steps, the clock is smooth and within a few ms.
    expect(worst).toBeLessThan(0.017);
    expect(t.now()).toBeGreaterThan(29.5);
  });

  it('is monotonic during steady playback (no visible jumps)', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    const t = new MediaElementTransport(el, { wall: w.now });
    t.play(0);
    w.run(500, () => t.now());
    let prev = t.now();
    let back = 0;
    w.run(10000, () => {
      const v = t.now();
      if (v < prev - 1e-9) back++;
      prev = v;
    });
    expect(back).toBe(0);
  });

  it('subtracts output latency (scaled by rate)', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    const t = new MediaElementTransport(el, { wall: w.now, latencySec: () => 0.04 });
    t.play(0);
    t.setRate(0.5);
    w.run(4000, () => t.now());
    expect(t.now()).toBeCloseTo(el.exact() - 0.02, 2);
  });

  it('changes rate on the element without a jump in song time, clamped to 50–100%', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    const t = new MediaElementTransport(el, { wall: w.now });
    t.play(0);
    w.run(3000, () => t.now());
    const before = t.now();
    expect(t.setRate(0.75)).toBe(0.75);
    expect(el.playbackRate).toBe(0.75);
    expect(el.preservesPitch).toBe(true);
    expect(Math.abs(t.now() - before)).toBeLessThan(0.02);
    w.run(4000, () => t.now());
    expect(t.now() - before).toBeCloseTo(3, 1);
    expect(Math.abs(t.now() - el.exact())).toBeLessThan(0.02);
    expect(t.setRate(0.3)).toBe(0.5);
    expect(t.setRate(1.4)).toBe(1);
  });

  it('pause holds, seek moves (paused and playing)', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    const t = new MediaElementTransport(el, { wall: w.now });
    t.play(5);
    w.run(2000, () => t.now());
    t.pause();
    const p = t.now();
    expect(el.paused).toBe(true);
    w.run(1000);
    expect(t.now()).toBe(p);
    t.seek(42);
    expect(t.now()).toBe(42);
    expect(el.currentTime).toBe(42);
    t.play();
    w.run(1000, () => t.now());
    expect(t.now()).toBeCloseTo(42.96, 1);
    t.seek(60);
    w.run(1000, () => t.now());
    expect(t.now()).toBeCloseTo(60.96, 1);
  });

  it('runs a silent pre-roll for a negative start, then starts the element at 0', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    const timers = fakeTimers();
    const t = new MediaElementTransport(el, { wall: w.now, setTimer: timers.set(w) });
    t.play(-3);
    expect(t.now()).toBeCloseTo(-3, 5);
    w.run(1500);
    expect(t.now()).toBeCloseTo(-1.5, 2);
    expect(el.paused).toBe(true);
    w.run(1500, () => timers.fire(w));
    expect(el.paused).toBe(false);
    expect(el.plays).toBe(1);
    w.run(2000, () => t.now());
    expect(t.now()).toBeCloseTo(el.exact(), 1);
  });

  it('re-anchors when the element jumps by more than 50 ms', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    const t = new MediaElementTransport(el, { wall: w.now });
    t.play(0);
    w.run(2000, () => t.now());
    el.jump(0.3);
    w.run(600, () => t.now());
    expect(t.resyncs).toBeGreaterThanOrEqual(1);
    expect(Math.abs(t.now() - el.exact())).toBeLessThan(0.02);
  });

  it('keeps the song clock running past the end and reports ended', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    el.duration = 3;
    const t = new MediaElementTransport(el, { wall: w.now });
    let ended = 0;
    t.onEnded(() => ended++);
    t.play(0);
    w.run(3200, () => t.now());
    el.emit('ended');
    w.run(800, () => t.now());
    expect(ended).toBe(1);
    expect(t.now()).toBeGreaterThan(3.5);
  });

  it('reports stalled only after `waiting` lasts > 300 ms, and holds the clock meanwhile', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    const t = new MediaElementTransport(el, { wall: w.now });
    t.play(0);
    w.run(1000, () => t.now());
    el.pause(); // the element stops producing (buffer underrun)
    el.emit('waiting');
    w.run(200, () => t.now());
    expect(t.stalled).toBe(false);
    const held = t.now();
    w.run(300, () => t.now());
    expect(t.stalled).toBe(true);
    expect(t.now()).toBeCloseTo(held, 2);
    void el.play();
    expect(t.stalled).toBe(false);
  });

  it('dispose removes listeners and releases the source', () => {
    const w = new Wall();
    const el = new FakeEl(w);
    let released = 0;
    const t = new MediaElementTransport(el, { wall: w.now, onDispose: () => released++ });
    t.play(0);
    t.dispose();
    t.dispose();
    expect(el.paused).toBe(true);
    expect(el.listenerCount()).toBe(0);
    expect(released).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// DualRateTransport

class LogTransport implements Transport {
  log: string[] = [];
  pos = 0;
  running = false;
  rate = 1;
  vol = -1;
  disposed = false;
  readonly rates = null;
  readonly stalled = false;
  readonly leadIn = true;
  readonly duration = 100;
  private ended = new Set<() => void>();
  constructor(readonly name: string, readonly pitchPreserved: boolean) {}
  now() {
    return this.pos;
  }
  play(at?: number) {
    if (at !== undefined) this.pos = at;
    this.running = true;
    this.log.push(`play ${at}`);
  }
  pause() {
    this.running = false;
    this.log.push('pause');
  }
  seek(t: number) {
    this.pos = t;
    this.log.push(`seek ${t}`);
  }
  setRate(r: number) {
    this.rate = r;
    return r;
  }
  onEnded(cb: () => void) {
    this.ended.add(cb);
    return () => this.ended.delete(cb);
  }
  fireEnded() {
    for (const cb of this.ended) cb();
  }
  setVolume(v: number) {
    this.vol = v;
  }
  dispose() {
    this.disposed = true;
  }
}

function dual(opts: { stretch?: boolean; backing?: boolean } = {}) {
  const made: Record<string, LogTransport> = {};
  const t = new DualRateTransport(
    (kind: EngineKind, track: PlayTrack) => {
      if (kind === 'stretch' && opts.stretch === false) return null;
      if (track === 'backing' && !opts.backing) return null;
      const x = new LogTransport(`${kind}:${track}`, kind === 'stretch');
      made[x.name] = x;
      return x;
    },
    { hasBacking: !!opts.backing, volume: 0.8 },
  );
  return { t, made };
}

describe('DualRateTransport (file songs)', () => {
  it('plays the Web Audio buffer at 100% and hands over to the media element below 100%', () => {
    const { t, made } = dual();
    expect(t.engine).toBe('exact');
    t.play(-3);
    made['exact:original'].pos = 12.5;
    expect(t.setRate(0.75)).toBe(0.75);
    expect(t.engine).toBe('stretch');
    expect(made['exact:original'].running).toBe(false);
    expect(made['stretch:original'].log).toEqual(['play 12.5']);
    expect(made['stretch:original'].rate).toBe(0.75);
    expect(made['stretch:original'].vol).toBe(0.8);
    expect(t.pitchPreserved).toBe(true);
    made['stretch:original'].pos = 20;
    t.setRate(1);
    expect(t.engine).toBe('exact');
    expect(made['exact:original'].log.at(-1)).toBe('play 20');
  });

  it('hands over while paused with a seek (keeps the paused state)', () => {
    const { t, made } = dual();
    made['exact:original'].pos = 7;
    t.setRate(0.5);
    expect(made['stretch:original'].log).toEqual(['seek 7']);
    expect(made['stretch:original'].running).toBe(false);
  });

  it('stays on the buffer (pitch drops) when no element can be made', () => {
    const { t, made } = dual({ stretch: false });
    t.setRate(0.5);
    expect(t.engine).toBe('exact');
    expect(made['exact:original'].rate).toBe(0.5);
    expect(t.pitchPreserved).toBe(false);
  });

  it('switches between backing and original at the current position', () => {
    const { t, made } = dual({ backing: true });
    expect(isTrackSwitchable(t)).toBe(true);
    expect(t.track).toBe('backing');
    t.play(0);
    made['exact:backing'].pos = 33;
    t.setTrack('original');
    expect(t.track).toBe('original');
    expect(made['exact:original'].log).toEqual(['play 33']);
    expect(made['exact:backing'].running).toBe(false);
    t.setVolume(0.3);
    expect(made['exact:backing'].vol).toBe(0.3);
    expect(made['exact:original'].vol).toBe(0.3);
  });

  it('forwards ended only from the playing engine, and disposes everything', () => {
    const { t, made } = dual();
    let ended = 0;
    t.onEnded(() => ended++);
    t.setRate(0.5);
    made['exact:original'].fireEnded();
    expect(ended).toBe(0);
    made['stretch:original'].fireEnded();
    expect(ended).toBe(1);
    t.dispose();
    expect(made['exact:original'].disposed && made['stretch:original'].disposed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// SyncedVideoTransport

/**
 * YouTube player stand-in: after playVideo() it buffers `startDelayMs`, a seek buffers
 * `seekDelayMs` (time frozen at the target), `stall()` buffers, `ad()` freezes the time while the
 * state stays PLAYING. Its clock can run slightly fast (`drift`) to exercise resyncs.
 */
class FakeVideo implements SyncedPlayerLike {
  state: number = YT_STATE.CUED;
  rate = 1;
  muted = false;
  volume = -1;
  startDelayMs = 300;
  seekDelayMs = 150;
  /** Extra speed of the video clock (0.003 = 3 ms per second fast). */
  drift = 0;
  log: string[] = [];
  private pos = 0;
  private anchor = 0;
  private holdUntil = 0;
  /** An ad plays until then: state PLAYING, content time frozen, seeks wait for it. */
  private adUntil = 0;
  private want = false;
  constructor(private readonly wall: Wall) {}
  private moving(): boolean {
    return this.want && this.wall.t >= this.holdUntil && this.wall.t >= this.adUntil;
  }
  private settle(): void {
    const until = Math.max(this.holdUntil, this.adUntil);
    if (this.want && until && this.wall.t >= until) {
      this.anchor = until;
      this.holdUntil = 0;
      this.adUntil = 0;
      this.state = YT_STATE.PLAYING;
    }
  }
  getCurrentTime(): number {
    this.settle();
    if (!this.moving()) return this.pos;
    return this.pos + ((this.wall.t - this.anchor) / 1000) * this.rate * (1 + this.drift);
  }
  getPlayerState(): number {
    this.settle();
    return this.state;
  }
  getDuration() {
    return 200;
  }
  private freeze(): void {
    this.pos = this.getCurrentTime();
    this.anchor = this.wall.t;
  }
  private hold(ms: number): void {
    this.freeze();
    this.holdUntil = this.wall.t + ms;
    if (this.wall.t >= this.adUntil) this.state = YT_STATE.BUFFERING;
  }
  playVideo() {
    this.log.push('play');
    if (this.want) return;
    this.want = true;
    this.anchor = this.wall.t;
    this.hold(this.startDelayMs);
  }
  pauseVideo() {
    this.log.push('pause');
    this.freeze();
    this.want = false;
    this.holdUntil = 0;
    this.state = YT_STATE.PAUSED;
  }
  seekTo(t: number) {
    this.log.push(`seek ${t.toFixed(3)}`);
    this.pos = t;
    this.anchor = this.wall.t;
    if (this.want) this.hold(this.seekDelayMs);
  }
  setPlaybackRate(r: number) {
    this.freeze();
    this.log.push(`rate ${r}`);
    this.rate = r;
  }
  getAvailablePlaybackRates() {
    return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
  }
  onStateChange() {
    return () => undefined;
  }
  mute() {
    this.muted = true;
  }
  unMute() {
    this.muted = false;
  }
  setVolume(v: number) {
    this.volume = v;
  }
  destroy() {
    this.log.push('destroy');
  }
  stall(ms: number) {
    this.hold(ms);
  }
  ad(ms: number) {
    this.freeze();
    this.adUntil = this.wall.t + ms;
    this.state = YT_STATE.PLAYING;
  }
}

class FakeAudio implements AudioMaster {
  pos = 0;
  running = false;
  rate = 1;
  muted = false;
  vol = -1;
  disposed = false;
  stalled = false;
  readonly rates = null;
  readonly leadIn = true;
  readonly pitchPreserved = true;
  readonly duration = 180;
  private anchor = 0;
  private ended = new Set<() => void>();
  log: string[] = [];
  constructor(private readonly wall: Wall) {}
  now() {
    return this.running ? this.pos + ((this.wall.t - this.anchor) / 1000) * this.rate : this.pos;
  }
  play(at?: number) {
    if (at !== undefined) this.pos = at;
    this.anchor = this.wall.t;
    this.running = true;
    this.log.push(`play ${this.pos.toFixed(3)}`);
  }
  pause() {
    this.pos = this.now();
    this.running = false;
    this.log.push('pause');
  }
  seek(t: number) {
    this.pos = t;
    this.anchor = this.wall.t;
  }
  setRate(r: number) {
    this.pos = this.now();
    this.anchor = this.wall.t;
    this.rate = r;
    return r;
  }
  setMuted(m: boolean) {
    this.muted = m;
  }
  setVolume(v: number) {
    this.vol = v;
  }
  onEnded(cb: () => void) {
    this.ended.add(cb);
    return () => this.ended.delete(cb);
  }
  fireEnded() {
    for (const cb of [...this.ended]) cb();
  }
  dispose() {
    this.disposed = true;
  }
}

function synced(opts: { drift?: number } = {}) {
  const w = new Wall();
  const v = new FakeVideo(w);
  v.drift = opts.drift ?? 0;
  const a = new FakeAudio(w);
  const t = new SyncedVideoTransport(v, a, { wall: w.now, volume: 0.9 });
  /** One engine frame: read the clock and the stall flag. */
  const frame = () => {
    t.now();
    void t.stalled;
  };
  return { w, v, a, t, frame };
}

describe('SyncedVideoTransport (muted video + backing audio)', () => {
  it('mutes the video and plays the backing; holds the clock until the video really starts', () => {
    const { w, v, a, t, frame } = synced();
    expect(v.muted).toBe(true);
    expect(a.muted).toBe(false);
    t.play(0);
    expect(t.now()).toBe(0);
    expect(a.running).toBe(false);
    w.run(250, frame);
    expect(t.now()).toBe(0);
    expect(t.stalled).toBe(false);
    w.run(200, frame);
    expect(a.running).toBe(true);
    expect(t.snapshot.phase).toBe('playing');
    // The audio started where the picture was.
    expect(Math.abs(v.getCurrentTime() - a.now())).toBeLessThan(0.05);
  });

  it('keeps |video − audio| within ~50 ms by seeking the video (state machine under drift)', () => {
    const { w, v, a, t, frame } = synced({ drift: 0.004 });
    t.play(0);
    let worst = 0;
    let frames = 0;
    let off = 0;
    w.run(60000, () => {
      frame();
      const s = t.snapshot;
      if (s.phase !== 'playing' || w.t < 4000) return;
      const d = Math.abs(v.getCurrentTime() - a.now());
      worst = Math.max(worst, d);
      frames++;
      if (d > 0.06) off++;
    });
    // Off by more than 60 ms only briefly, while a resync seek lands.
    expect(off / frames).toBeLessThan(0.03);
    // 4 ms/s drift → crosses 50 ms every ~12 s → a handful of resyncs, never far off.
    expect(t.snapshot.resyncs).toBeGreaterThanOrEqual(2);
    expect(t.snapshot.resyncs).toBeLessThan(15);
    expect(worst).toBeLessThan(0.2);
    expect(v.log.some((l) => l.startsWith('seek'))).toBe(true);
    // Audio is the master: it was never paused or moved by the resyncs.
    expect(a.log.filter((l) => l === 'pause')).toHaveLength(1); // the pause inside play()
  });

  it('seeks the video to the audio when it is more than 50 ms off', () => {
    const { w, v, a, t, frame } = synced();
    t.play(10);
    w.run(2000, frame);
    v.seekTo(v.getCurrentTime() + 0.2); // something knocks the video 200 ms ahead
    v.log.length = 0;
    w.run(2000, frame);
    const seeks = v.log.filter((l) => l.startsWith('seek'));
    expect(seeks.length).toBeGreaterThanOrEqual(1);
    expect(Math.abs(Number(seeks[0].split(' ')[1]) - a.now())).toBeLessThan(2.5);
    expect(Math.abs(v.getCurrentTime() - a.now())).toBeLessThan(0.06);
  });

  it('rides out a short video stall without pausing the audio', () => {
    const { w, v, a, t, frame } = synced();
    t.play(0);
    w.run(3000, frame);
    v.stall(600);
    w.run(1000, () => {
      frame();
      expect(t.stalled).toBe(false);
    });
    expect(a.running).toBe(true);
    w.run(2000, frame);
    expect(Math.abs(v.getCurrentTime() - a.now())).toBeLessThan(0.06);
  });

  it('pauses the audio and reports stalled when the video stalls > 1 s, until it moves again', () => {
    const { w, v, a, t, frame } = synced();
    t.play(0);
    w.run(5000, frame);
    v.stall(4000);
    w.run(600, frame);
    expect(t.stalled).toBe(false);
    w.run(800, frame);
    expect(t.stalled).toBe(true);
    expect(a.running).toBe(false);
    const frozen = t.now();
    w.run(1500, frame);
    expect(t.now()).toBe(frozen);
    expect(t.stalled).toBe(true);
    w.run(1500, frame); // the video plays again
    expect(t.stalled).toBe(false);
    expect(t.snapshot.phase).toBe('recovered');
    expect(a.running).toBe(false);
    // What the engine does next: pause, count in, play from the frozen time.
    t.pause();
    w.run(2000, frame);
    t.play(frozen);
    expect(v.log.at(-2)).toBe(`seek ${frozen.toFixed(3)}`);
    w.run(600, frame);
    expect(a.running).toBe(true);
    expect(Math.abs(a.now() - frozen)).toBeLessThan(0.5);
  });

  it('treats an ad (PLAYING, time frozen) like a stall', () => {
    const { w, v, t, frame } = synced();
    t.play(0);
    w.run(4000, frame);
    v.ad(5000);
    w.run(1600, frame);
    expect(t.stalled).toBe(true);
    w.run(4000, frame);
    expect(t.stalled).toBe(false);
  });

  it('reports stalled when the video does not start within 3 s (pre-roll ad)', () => {
    const { w, v, t, frame } = synced();
    v.startDelayMs = 8000;
    t.play(0);
    w.run(2900, frame);
    expect(t.stalled).toBe(false);
    w.run(300, frame);
    expect(t.stalled).toBe(true);
    expect(t.now()).toBe(0);
  });

  it('snaps the rate to the video’s list and applies the same rate to both', () => {
    const { w, v, a, t, frame } = synced();
    t.play(0);
    w.run(2000, frame);
    expect(t.rates).toEqual([0.5, 0.75, 1]);
    expect(t.setRate(0.7)).toBe(0.75);
    expect(v.rate).toBe(0.75);
    expect(a.rate).toBe(0.75);
    expect(t.rate).toBe(0.75);
    expect(t.pitchPreserved).toBe(true);
    w.run(8000, frame);
    expect(Math.abs(v.getCurrentTime() - a.now())).toBeLessThan(0.06);
  });

  it('seek moves both; pause pauses both', () => {
    const { w, v, a, t, frame } = synced();
    t.play(0);
    w.run(2000, frame);
    t.seek(50);
    expect(v.log.at(-1)).toBe('seek 50.000');
    expect(a.now()).toBeCloseTo(50, 2);
    w.run(2000, frame);
    expect(Math.abs(v.getCurrentTime() - a.now())).toBeLessThan(0.06);
    t.pause();
    expect(a.running).toBe(false);
    expect(v.state).toBe(YT_STATE.PAUSED);
    expect(t.snapshot.phase).toBe('idle');
  });

  it('toggles between the backing and the video’s original sound', () => {
    const { v, a, t } = synced();
    expect(t.track).toBe('backing');
    t.setTrack('original');
    expect(a.muted).toBe(true);
    expect(v.muted).toBe(false);
    expect(v.volume).toBe(90);
    t.setTrack('backing');
    expect(a.muted).toBe(false);
    expect(v.muted).toBe(true);
  });

  it('ends when the backing ends and disposes both sides', () => {
    const { w, v, a, t, frame } = synced();
    let ended = 0;
    t.onEnded(() => ended++);
    t.play(0);
    w.run(1000, frame);
    a.fireEnded();
    expect(ended).toBe(1);
    expect(v.log.at(-1)).toBe('pause');
    t.dispose();
    expect(a.disposed).toBe(true);
    expect(v.log.at(-1)).toBe('destroy');
  });
});
