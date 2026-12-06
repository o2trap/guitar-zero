import { describe, expect, it } from 'vitest';
import type { LevelChart } from '../../types';
import {
  CtxPerfMap,
  ExpectedChords,
  levelToMeter,
  MicInputSource,
  minLevelFor,
  passesSensitivity,
  songTimeAtPerf,
  songTimeSameCtx,
  TapInput,
  type InputClock,
  type MicLike,
  type MicStrum,
} from './input';

const level: LevelChart = {
  difficulty: 'beginner',
  chords: [
    { time: 2, duration: 4, chord: 'G' },
    { time: 6, duration: 4, chord: 'C' },
  ],
  strums: [
    { time: 2, chord: 'G', isChange: true },
    { time: 4, chord: 'G', isChange: false },
    { time: 6, chord: 'C', isChange: true },
  ],
};

function clock(over: Partial<{ song: number; rate: number; latency: number; accepting: boolean }> = {}): InputClock & { song: number } {
  const c = { song: 0, rate: 1, latency: 0, accepting: true, ...over };
  return {
    get song() {
      return c.song;
    },
    set song(v: number) {
      c.song = v;
    },
    songNow: () => c.song,
    rate: () => c.rate,
    latencyMs: () => c.latency,
    accepting: () => c.accepting,
  };
}

class FakeMic implements MicLike {
  ctx = { currentTime: 0 };
  provider: ((t: number) => string | null) | null = null;
  private cb: ((s: MicStrum) => void) | null = null;
  level() {
    return 0.2;
  }
  onStrum(cb: (s: MicStrum) => void) {
    this.cb = cb;
    return () => {
      this.cb = null;
    };
  }
  setExpectedChordProvider(fn: (t: number) => string | null) {
    this.provider = fn;
  }
  strum(s: Partial<MicStrum> & { ctxTime: number }) {
    this.cb?.({ strength: 0.6, chord: 'G', confidence: 0.9, ...s });
  }
  get listening() {
    return this.cb !== null;
  }
}

describe('song time mapping helpers', () => {
  it('walks back from the current song time by the event age, scaled by rate', () => {
    expect(songTimeSameCtx(9.8, 10, 30, 1)).toBeCloseTo(29.8);
    expect(songTimeSameCtx(9.8, 10, 30, 0.5)).toBeCloseTo(29.9);
    expect(songTimeAtPerf(1000, 1250, 12, 1)).toBeCloseTo(11.75);
    expect(songTimeAtPerf(1000, 1250, 12, 0.75)).toBeCloseTo(11.8125);
  });
});

describe('CtxPerfMap', () => {
  it('recovers the ctx↔performance offset from block-quantised currentTime readings', () => {
    const m = new CtxPerfMap();
    expect(m.ready).toBe(false);
    const trueOff = 1234.5; // ctx ms = perf ms + 1234.5
    const block = 128 / 48000;
    // Read every ~7 ms; currentTime only advances once per render quantum (lags by up to one block).
    for (let perf = 0; perf < 1000; perf += 7.3) {
      const ctxTrue = (perf + trueOff) / 1000;
      const ctxReported = Math.floor(ctxTrue / block) * block;
      m.sample(ctxReported, perf);
    }
    expect(m.ready).toBe(true);
    expect(Math.abs(m.offsetMs() - trueOff)).toBeLessThan(block * 1000 + 0.01);
    const perfAt = m.perfAt((500 + trueOff) / 1000);
    expect(Math.abs(perfAt - 500)).toBeLessThan(3);
    expect(m.ctxAt(m.perfAt(3.21))).toBeCloseTo(3.21, 9);
  });

  it('forgets samples older than its window', () => {
    const m = new CtxPerfMap(100);
    m.sample(10, 0); // offset 10000
    m.sample(1, 500); // offset 500; first sample is now 500 ms old
    expect(m.offsetMs()).toBe(500);
  });
});

describe('ExpectedChords', () => {
  const e = new ExpectedChords(level, 0.3);
  it('uses the nearest strum target within the window (an early strum on a change checks the NEW chord)', () => {
    expect(e.at(5.8)).toBe('C');
    expect(e.at(6.1)).toBe('C');
    expect(e.at(4.1)).toBe('G');
  });
  it('falls back to the chord sounding, else null', () => {
    expect(e.at(3)).toBe('G');
    expect(e.at(7.5)).toBe('C');
    expect(e.at(1)).toBeNull();
    expect(e.at(11)).toBeNull();
  });
});

describe('sensitivity', () => {
  it('maps sensitivity to a level gate and RMS to the meter scale', () => {
    expect(minLevelFor(1)).toBeLessThan(minLevelFor(0.5));
    expect(minLevelFor(0.5)).toBeLessThan(minLevelFor(0));
    expect(levelToMeter(1)).toBe(1);
    expect(levelToMeter(0.001)).toBeCloseTo(0, 5);
    expect(levelToMeter(0)).toBe(0);
    expect(levelToMeter(0.01)).toBeCloseTo(1 / 3, 5);
    expect(passesSensitivity(0.6, 0.6)).toBe(true);
    expect(passesSensitivity(0.2, 0.6)).toBe(false);
    expect(passesSensitivity(0.2, 1)).toBe(true);
    expect(passesSensitivity(0.4, 0)).toBe(false);
  });
});

describe('MicInputSource', () => {
  it('same AudioContext as the transport: exact age, latency offset applied, chordOk forwarded', () => {
    const mic = new FakeMic();
    const c = clock({ latency: -50 });
    const src = new MicInputSource({ mic, clock: c, level, goodWindow: 0.3, transportCtx: mic.ctx, every: () => () => undefined });
    const got: [number, boolean | undefined][] = [];
    src.onStrum((t, ok) => got.push([t, ok]));
    src.start();
    // Strum attack at ctx 20.00 s, delivered 0.22 s later; song is at 6.27 then.
    mic.ctx.currentTime = 20.22;
    c.song = 6.27;
    mic.strum({ ctxTime: 20.0, chordOk: false });
    expect(got).toHaveLength(1);
    expect(got[0][0]).toBeCloseTo(6.27 - 0.22 - 0.05, 9);
    expect(got[0][1]).toBe(false);
    src.stop();
    expect(mic.listening).toBe(false);
  });

  it('different clocks (YouTube / own context): maps via performance.now()', () => {
    const mic = new FakeMic();
    let perf = 0;
    const ticks: (() => void)[] = [];
    const c = clock({ rate: 0.5 });
    const src = new MicInputSource({
      mic,
      clock: c,
      level,
      goodWindow: 0.3,
      transportCtx: null,
      now: () => perf,
      every: (fn) => {
        ticks.push(fn);
        return () => undefined;
      },
    });
    const got: number[] = [];
    src.onStrum((t) => got.push(t));
    // Mic clock = perf/1000 + 100 s.
    const advance = (ms: number) => {
      perf += ms;
      mic.ctx.currentTime = perf / 1000 + 100;
      ticks.forEach((f) => f());
    };
    advance(0);
    src.start();
    advance(1000);
    // Attack at perf 900 ms (ctx 100.9); now perf 1000, song 3.0 at half speed → 3.0 − 0.1·0.5.
    c.song = 3.0;
    mic.strum({ ctxTime: 100.9 });
    expect(got[0]).toBeCloseTo(2.95, 6);
  });

  it('asks the level for the expected chord at the strum time (latency included)', () => {
    const mic = new FakeMic();
    const c = clock({ latency: 0 });
    const src = new MicInputSource({ mic, clock: c, level, goodWindow: 0.3, transportCtx: mic.ctx });
    src.start();
    mic.ctx.currentTime = 50;
    c.song = 6.0;
    expect(mic.provider?.(50 - 0.1)).toBe('C'); // song 5.9 → near the C change
    expect(mic.provider?.(50 - 1)).toBe('G'); // song 5.0
    src.stop();
    expect(mic.provider?.(50)).toBeNull();
  });

  it('ignores strums while not accepting, too quiet, or too old', () => {
    const mic = new FakeMic();
    const c = clock({ accepting: false });
    const heard: boolean[] = [];
    const src = new MicInputSource({ mic, clock: c, level, goodWindow: 0.3, transportCtx: mic.ctx, sensitivity: 0.6, onHeard: (_s, counted) => heard.push(counted) });
    const got: number[] = [];
    src.onStrum((t) => got.push(t));
    src.start();
    mic.ctx.currentTime = 10;
    mic.strum({ ctxTime: 9.8 });
    expect(got).toHaveLength(0);
    (c as unknown as { accepting: () => boolean }).accepting = () => true;
    mic.strum({ ctxTime: 9.8, strength: 0.05 });
    mic.strum({ ctxTime: 5 });
    expect(got).toHaveLength(0);
    mic.strum({ ctxTime: 9.8 });
    expect(got).toHaveLength(1);
    expect(heard).toEqual([false, false, false, true]);
  });
});

describe('TapInput', () => {
  function keyTarget() {
    let handler: ((e: KeyboardEvent) => void) | null = null;
    return {
      addEventListener: (_: string, h: EventListener) => {
        handler = h as unknown as (e: KeyboardEvent) => void;
      },
      removeEventListener: () => {
        handler = null;
      },
      press(key: string, timeStamp: number, extra: Partial<KeyboardEvent> = {}) {
        let prevented = false;
        handler?.({ key, code: key === ' ' ? 'Space' : key, timeStamp, repeat: false, preventDefault: () => (prevented = true), ...extra } as KeyboardEvent);
        return prevented;
      },
      get attached() {
        return handler !== null;
      },
    };
  }

  it('back-dates key presses and applies the latency offset; chordOk is undefined', () => {
    const target = keyTarget();
    const c = clock({ latency: 20 });
    c.song = 10;
    const tap = new TapInput({ clock: c, target, pad: () => () => undefined, now: () => 1100 });
    const got: [number, boolean | undefined][] = [];
    tap.onStrum((t, ok) => got.push([t, ok]));
    tap.start();
    expect(target.press(' ', 1000)).toBe(true);
    expect(got[0][0]).toBeCloseTo(10 - 0.1 + 0.02, 9);
    expect(got[0][1]).toBeUndefined();
    expect(target.press('Enter', 1100, { repeat: true })).toBe(true); // swallowed, no strum
    expect(got).toHaveLength(1);
    tap.stop();
    expect(target.attached).toBe(false);
  });

  it("leaves keys alone when strums don't count (pause menu owns Space/Enter)", () => {
    const target = keyTarget();
    const c = clock({ accepting: false });
    const tap = new TapInput({ clock: c, target, pad: () => () => undefined });
    const got: number[] = [];
    tap.onStrum((t) => got.push(t));
    tap.start();
    expect(target.press(' ', 0)).toBe(false);
    tap.pointer(0);
    expect(got).toHaveLength(0);
  });

  it('gamepad A strums', () => {
    let pad: ((i: string) => void) | null = null;
    const c = clock();
    c.song = 2;
    const tap = new TapInput({
      clock: c,
      target: keyTarget(),
      pad: (cb) => {
        pad = cb as (i: string) => void;
        return () => (pad = null);
      },
    });
    const got: number[] = [];
    tap.onStrum((t) => got.push(t));
    tap.start();
    pad!('confirm');
    pad!('back');
    expect(got).toEqual([2]);
  });
});
