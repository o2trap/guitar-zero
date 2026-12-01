import { describe, expect, it } from 'vitest';
import { RunTracker } from './runTracker';

describe('RunTracker', () => {
  it('counts only time in the playing state', () => {
    let t = 0;
    const r = new RunTracker(() => t);
    r.state('countin');
    t = 3000;
    r.state('playing');
    t = 13_000;
    r.state('paused');
    t = 60_000;
    r.state('resuming');
    t = 63_000;
    r.state('playing');
    t = 68_000;
    expect(r.playedSec()).toBeCloseTo(15);
    r.state('waiting');
    t = 90_000;
    r.state('finished');
    expect(r.playedSec()).toBeCloseTo(15);
  });

  it('remembers the slowest speed', () => {
    const r = new RunTracker(() => 0);
    expect(r.minSpeed).toBe(1);
    r.speed(0.75);
    r.speed(0.5);
    r.speed(1);
    r.speed(Number.NaN);
    r.speed(0);
    expect(r.minSpeed).toBe(0.5);
  });
});
