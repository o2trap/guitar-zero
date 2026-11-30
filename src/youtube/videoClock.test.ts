import { describe, expect, it } from 'vitest';
import { VideoClock } from './videoClock';
import { YT_STATE } from './ytApi';

class FakePlayer {
  time = 0;
  state: number = YT_STATE.PLAYING;
  rate = 1;
  getCurrentTime() {
    return this.time;
  }
  getPlayerState() {
    return this.state;
  }
  getPlaybackRate() {
    return this.rate;
  }
}

function setup() {
  const p = new FakePlayer();
  let wall = 1000; // ms
  const clock = new VideoClock(p, { now: () => wall });
  return {
    p,
    clock,
    advance(ms: number) {
      wall += ms;
    },
  };
}

describe('VideoClock', () => {
  it('interpolates between stepped player updates', () => {
    const { p, clock, advance } = setup();
    p.time = 10;
    expect(clock.now()).toBe(10);
    // The player only updates every 250 ms; the clock moves every frame.
    const seen: number[] = [];
    for (let f = 1; f <= 30; f++) {
      advance(1000 / 60);
      if (f % 15 === 0) p.time = 10 + (f * (1000 / 60)) / 1000;
      seen.push(clock.now());
    }
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThan(seen[i - 1]);
    expect(seen[seen.length - 1]).toBeCloseTo(10.5, 2);
  });

  it('resyncs on drift > 50 ms (e.g. a seek) but slews smaller errors', () => {
    const { p, clock, advance } = setup();
    p.time = 5;
    clock.now();
    advance(100);
    p.time = 5.1 + 0.03; // 30 ms ahead: slewed, not jumped
    const before = clock.resyncs;
    const t1 = clock.now();
    expect(clock.resyncs).toBe(before);
    expect(t1).toBeGreaterThan(5.1);
    expect(t1 - 5.1).toBeLessThanOrEqual(0.0021); // <= 2 ms per 100 ms of slew
    advance(16);
    p.time = 40; // seek
    expect(clock.now()).toBe(40);
    expect(clock.resyncs).toBe(before + 1);
    advance(100);
    p.time = 40.1 - 0.06; // 60 ms behind: hard resync
    expect(clock.now()).toBeCloseTo(40.04, 6);
    expect(clock.resyncs).toBe(before + 2);
  });

  it('converges to a constant small offset by slewing', () => {
    const { p, clock, advance } = setup();
    p.time = 0;
    clock.now();
    // Player consistently reports 40 ms later than our anchor would predict.
    let t = 0.04;
    let last = 0;
    for (let i = 0; i < 600; i++) {
      advance(1000 / 60);
      t += 1 / 60;
      p.time = t;
      last = clock.now();
    }
    expect(Math.abs(last - t)).toBeLessThan(0.005);
  });

  it('holds the player time while paused / buffering and re-anchors on resume', () => {
    const { p, clock, advance } = setup();
    p.time = 3;
    clock.now();
    advance(500);
    p.time = 3.5;
    p.state = YT_STATE.PAUSED;
    expect(clock.now()).toBe(3.5);
    advance(1000);
    expect(clock.now()).toBe(3.5);
    expect(clock.isPlaying).toBe(false);
    p.state = YT_STATE.BUFFERING;
    advance(300);
    expect(clock.now()).toBe(3.5);
    p.state = YT_STATE.PLAYING;
    expect(clock.now()).toBe(3.5);
    advance(200);
    expect(clock.now()).toBeCloseTo(3.7, 6);
  });

  it('re-anchors on a playback rate change and interpolates at the new rate', () => {
    const { p, clock, advance } = setup();
    p.time = 10;
    clock.now();
    advance(1000);
    p.time = 11;
    expect(clock.now()).toBeCloseTo(11, 6);
    p.rate = 0.5;
    const r = clock.resyncs;
    expect(clock.now()).toBeCloseTo(11, 6);
    expect(clock.resyncs).toBe(r + 1);
    expect(clock.playbackRate).toBe(0.5);
    advance(1000);
    expect(clock.now()).toBeCloseTo(11.5, 6);
  });

  it('holds when the reading is stuck for > 1 s while PLAYING, resumes when it moves', () => {
    const { p, clock, advance } = setup();
    p.time = 20;
    clock.now();
    for (let i = 0; i < 50; i++) {
      advance(16);
      clock.now();
    }
    // 0.8 s without a fresh reading: still interpolating.
    expect(clock.now()).toBeCloseTo(20.8, 6);
    advance(400);
    expect(clock.now()).toBe(20);
    expect(clock.isPlaying).toBe(false);
    advance(16);
    p.time = 20.016;
    expect(clock.now()).toBe(20.016);
    advance(100);
    expect(clock.now()).toBeCloseTo(20.116, 6);
  });

  it('invalidate() forces a re-anchor', () => {
    const { p, clock, advance } = setup();
    p.time = 1;
    clock.now();
    advance(100);
    p.time = 1.12;
    clock.invalidate();
    expect(clock.now()).toBe(1.12);
  });
});
