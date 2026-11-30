import { describe, expect, it } from 'vitest';
import { BufferTransport, StallDetector, StartGate, withStallDetection, YouTubeTransport, YT_STATE, type VideoClockLike, type VideoPlayerLike } from './transport';

// ---------- fakes ----------

class FakePlayer implements VideoPlayerLike {
  t = 0;
  state: number = YT_STATE.CUED;
  rate = 1;
  available = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  volume = -1;
  destroyed = false;
  log: string[] = [];
  private cbs = new Set<(s: number) => void>();
  getCurrentTime() {
    return this.t;
  }
  getPlayerState() {
    return this.state;
  }
  getDuration() {
    return 200;
  }
  playVideo() {
    this.log.push('play');
    this.state = YT_STATE.PLAYING;
  }
  pauseVideo() {
    this.log.push('pause');
    this.state = YT_STATE.PAUSED;
  }
  seekTo(t: number) {
    this.log.push(`seek:${t}`);
    this.t = t;
  }
  setPlaybackRate(r: number) {
    this.log.push(`rate:${r}`);
    this.rate = r;
  }
  getAvailablePlaybackRates() {
    return this.available;
  }
  setVolume(v: number) {
    this.volume = v;
  }
  destroy() {
    this.destroyed = true;
  }
  onStateChange(cb: (s: number) => void) {
    this.cbs.add(cb);
    return () => this.cbs.delete(cb);
  }
  emit(s: number) {
    this.state = s;
    for (const cb of this.cbs) cb(s);
  }
  get listeners() {
    return this.cbs.size;
  }
}

function fakeClock(p: FakePlayer): VideoClockLike & { stalledFlag: boolean } {
  return {
    stalledFlag: false,
    now: () => p.t,
    get stalled() {
      return this.stalledFlag;
    },
  };
}

interface Started {
  when: number;
  offset: number;
  rate: number;
}

function fakeCtx() {
  const started: Started[] = [];
  let stops = 0;
  const ctx = {
    currentTime: 0,
    state: 'running',
    destination: {},
    resume: async () => undefined,
    createGain: () => ({
      gain: {
        value: 1,
        setTargetAtTime(v: number) {
          this.value = v;
        },
      },
      connect() {},
      disconnect() {},
    }),
    createBufferSource: () => {
      const src = {
        buffer: null,
        playbackRate: { value: 1 },
        connect() {},
        disconnect() {},
        start(when: number, offset: number) {
          started.push({ when, offset, rate: src.playbackRate.value });
        },
        stop() {
          stops++;
        },
      };
      return src;
    },
  };
  return { ctx, started, stops: () => stops };
}

// ---------- BufferTransport ----------

describe('BufferTransport', () => {
  const buffer = { duration: 120 } as AudioBuffer;

  it('schedules a silent lead-in for negative start times', () => {
    const f = fakeCtx();
    const t = new BufferTransport(f.ctx as unknown as AudioContext, buffer);
    expect(t.leadIn).toBe(true);
    expect(t.rates).toBeNull();
    t.play(-3);
    expect(f.started).toEqual([{ when: 3, offset: 0, rate: 1 }]);
    expect(t.now()).toBe(-3);
    f.ctx.currentTime = 1;
    expect(t.now()).toBeCloseTo(-2);
  });

  it('pauses, seeks and resumes on the song clock', () => {
    const f = fakeCtx();
    const t = new BufferTransport(f.ctx as unknown as AudioContext, buffer);
    t.play(10);
    f.ctx.currentTime = 2;
    expect(t.now()).toBeCloseTo(12);
    t.pause();
    f.ctx.currentTime = 5;
    expect(t.now()).toBeCloseTo(12);
    t.seek(30); // paused: no new source
    expect(f.started).toHaveLength(1);
    expect(t.now()).toBe(30);
    t.play();
    expect(f.started[1]).toEqual({ when: 5, offset: 30, rate: 1 });
  });

  it('restarts the source at the heard position on a rate change', () => {
    const f = fakeCtx();
    const t = new BufferTransport(f.ctx as unknown as AudioContext, buffer);
    t.play(0);
    f.ctx.currentTime = 4;
    expect(t.setRate(0.73)).toBe(0.73);
    expect(f.started[1]).toEqual({ when: 4, offset: 4, rate: 0.73 });
    f.ctx.currentTime = 6;
    expect(t.now()).toBeCloseTo(4 + 2 * 0.73);
    expect(t.setRate(0.2)).toBe(0.5); // clamped
  });

  it('never reports a stall and never fires ended by itself', () => {
    const f = fakeCtx();
    const t = new BufferTransport(f.ctx as unknown as AudioContext, buffer);
    let ended = 0;
    t.onEnded(() => ended++);
    t.play(0);
    f.ctx.currentTime = 500;
    expect(t.stalled).toBe(false);
    expect(ended).toBe(0);
  });
});

// ---------- YouTubeTransport ----------

describe('YouTubeTransport', () => {
  it('has no lead-in, keeps pitch and lists practice rates', () => {
    const p = new FakePlayer();
    const t = new YouTubeTransport(p, fakeClock(p), 180);
    expect(t.leadIn).toBe(false);
    expect(t.pitchPreserved).toBe(true);
    expect(t.rates).toEqual([0.5, 0.75, 1]);
    expect(t.duration).toBe(180);
    p.available = [1];
    expect(t.rates).toEqual([1]);
  });

  it('falls back to the player duration', () => {
    const p = new FakePlayer();
    expect(new YouTubeTransport(p, fakeClock(p)).duration).toBe(200);
  });

  it('seeks only when play(at) is away from the current time', () => {
    const p = new FakePlayer();
    const t = new YouTubeTransport(p, fakeClock(p));
    p.t = 10.02;
    t.play(10);
    expect(p.log).toEqual(['play']);
    t.pause();
    t.play(4);
    expect(p.log).toEqual(['play', 'pause', 'seek:4', 'play']);
  });

  it('snaps rates to what YouTube offers and reports the applied rate', () => {
    const p = new FakePlayer();
    const t = new YouTubeTransport(p, fakeClock(p));
    expect(t.setRate(0.85)).toBe(0.75);
    expect(p.rate).toBe(0.75);
    expect(t.rate).toBe(0.75);
    expect(t.setRate(0.95)).toBe(1);
    p.log = [];
    expect(t.setRate(1)).toBe(1);
    expect(p.log).toEqual([]); // unchanged: no call
  });

  it('only reports a stall once playback has really started', () => {
    const p = new FakePlayer();
    const c = fakeClock(p);
    const t = new YouTubeTransport(p, c);
    t.play(0);
    c.stalledFlag = true;
    p.state = YT_STATE.BUFFERING;
    expect(t.stalled).toBe(false); // still starting up
    p.t = 0.5;
    expect(t.stalled).toBe(true); // moved, now buffering
    p.state = YT_STATE.PLAYING;
    c.stalledFlag = false;
    expect(t.stalled).toBe(false);
    c.stalledFlag = true; // ad: playing but frozen
    expect(t.stalled).toBe(true);
    t.pause();
    expect(t.stalled).toBe(false); // we don't want it playing
  });

  it('re-arms the start gate on seek (a loop jump is not a stall)', () => {
    const p = new FakePlayer();
    const c = fakeClock(p);
    const t = new YouTubeTransport(p, c);
    t.play(0);
    p.t = 5;
    c.stalledFlag = true;
    expect(t.stalled).toBe(true);
    t.seek(2);
    expect(t.stalled).toBe(false);
    p.t = 2.2;
    expect(t.stalled).toBe(true);
  });

  it('invalidates the VideoClock after seeks and rate changes', () => {
    const p = new FakePlayer();
    let n = 0;
    const c = { ...fakeClock(p), invalidate: () => n++ };
    const t = new YouTubeTransport(p, c);
    t.seek(5);
    expect(n).toBe(1);
    t.setRate(0.75);
    expect(n).toBe(2);
    t.play(5); // already there: no seek
    expect(n).toBe(2);
    t.play(1);
    expect(n).toBe(3);
  });

  it('fires ended from the player state and cleans up on dispose', () => {
    const p = new FakePlayer();
    const t = new YouTubeTransport(p, fakeClock(p));
    let ended = 0;
    const off = t.onEnded(() => ended++);
    t.play(0);
    p.emit(YT_STATE.PLAYING);
    p.emit(YT_STATE.ENDED);
    expect(ended).toBe(1);
    off();
    p.emit(YT_STATE.ENDED);
    expect(ended).toBe(1);
    t.setVolume(0.5);
    expect(p.volume).toBe(50);
    t.dispose();
    expect(p.listeners).toBe(0);
    expect(p.destroyed).toBe(true);
  });

  it('accepts state events delivered as YT event objects', () => {
    const p = new FakePlayer();
    let cb: ((e: unknown) => void) | null = null;
    p.onStateChange = (f: (s: number) => void) => {
      cb = f as (e: unknown) => void;
      return () => true;
    };
    const t = new YouTubeTransport(p, fakeClock(p));
    let ended = 0;
    t.onEnded(() => ended++);
    cb!({ data: YT_STATE.ENDED });
    expect(ended).toBe(1);
  });
});

// ---------- pure helpers ----------

describe('StartGate', () => {
  it('opens once media moves past the start point', () => {
    const g = new StartGate();
    g.arm(10);
    expect(g.observe(10)).toBe(false);
    expect(g.observe(10.04)).toBe(false);
    expect(g.observe(10.1)).toBe(true);
    expect(g.observe(3)).toBe(true); // stays open
    g.arm(3);
    expect(g.started).toBe(false);
  });
});

describe('StallDetector', () => {
  it('flags frozen time while playing, after the threshold', () => {
    const d = new StallDetector(300);
    expect(d.sample(1, YT_STATE.PLAYING, 0)).toBe(false);
    expect(d.sample(1.1, YT_STATE.PLAYING, 100)).toBe(false);
    expect(d.sample(1.1, YT_STATE.PLAYING, 350)).toBe(false);
    expect(d.sample(1.1, YT_STATE.PLAYING, 401)).toBe(true);
    expect(d.sample(1.2, YT_STATE.PLAYING, 420)).toBe(false);
  });

  it('treats buffering as stalled and pause/end/cued as not', () => {
    const d = new StallDetector(300);
    expect(d.sample(5, YT_STATE.BUFFERING, 0)).toBe(true);
    expect(d.sample(5, YT_STATE.PAUSED, 1000)).toBe(false);
    expect(d.sample(5, YT_STATE.ENDED, 2000)).toBe(false);
    expect(d.sample(5, YT_STATE.CUED, 3000)).toBe(false);
    // An ad can report UNSTARTED with frozen time: counts once it stands still long enough.
    expect(d.sample(5, YT_STATE.UNSTARTED, 4000)).toBe(true);
  });

  it('withStallDetection wraps a smoothing clock', () => {
    const p = new FakePlayer();
    p.state = YT_STATE.PLAYING;
    let wall = 0;
    const c = withStallDetection({ now: () => p.t + 0.01 }, p, () => wall);
    expect(c.now()).toBeCloseTo(0.01);
    wall = 500;
    expect(c.stalled).toBe(true);
    p.t = 1;
    expect(c.stalled).toBe(false);
  });
});
