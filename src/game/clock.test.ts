import { describe, expect, it } from 'vitest';
import { SongClock } from './clock';

class FakeCtx {
  currentTime = 0;
  outputLatency?: number;
  baseLatency?: number;
}

describe('SongClock', () => {
  it('advances at rate 1 and 0.5', () => {
    const ctx = new FakeCtx();
    const c = new SongClock(ctx);
    ctx.currentTime = 10;
    c.start(0);
    ctx.currentTime = 12;
    expect(c.now()).toBeCloseTo(2);
    c.setRate(0.5);
    ctx.currentTime = 14;
    expect(c.now()).toBeCloseTo(3);
    expect(c.rate).toBe(0.5);

    const c2 = new SongClock(ctx);
    c2.start(5, 0.5);
    ctx.currentTime += 4;
    expect(c2.now()).toBeCloseTo(7);
  });

  it('pauses, resumes and seeks', () => {
    const ctx = new FakeCtx();
    const c = new SongClock(ctx);
    c.start(0);
    ctx.currentTime = 3;
    expect(c.pause()).toBeCloseTo(3);
    expect(c.running).toBe(false);
    ctx.currentTime = 100;
    expect(c.now()).toBeCloseTo(3);
    c.seek(42);
    expect(c.now()).toBe(42);
    c.start(c.audioTime());
    ctx.currentTime = 101;
    expect(c.now()).toBeCloseTo(43);
    c.seek(10);
    ctx.currentTime = 102;
    expect(c.now()).toBeCloseTo(11);
  });

  it('compensates output + base latency (scaled by rate) while running', () => {
    const ctx = new FakeCtx();
    ctx.outputLatency = 0.04;
    ctx.baseLatency = 0.01;
    const c = new SongClock(ctx);
    c.start(0, 0.5);
    ctx.currentTime = 2;
    expect(c.audioTime()).toBeCloseTo(1);
    expect(c.now()).toBeCloseTo(1 - 0.05 * 0.5);
    expect(c.songTimeAt(1)).toBeCloseTo(0.5 - 0.025);
    c.pause();
    expect(c.now()).toBeCloseTo(1);

    const raw = new SongClock(ctx, { compensateLatency: false });
    raw.start(0);
    ctx.currentTime = 3;
    expect(raw.now()).toBeCloseTo(1);
  });

  it('ignores invalid rates', () => {
    const ctx = new FakeCtx();
    const c = new SongClock(ctx);
    c.start(0, 0);
    expect(c.rate).toBe(1);
    c.setRate(Number.NaN);
    expect(c.rate).toBe(1);
  });
});
