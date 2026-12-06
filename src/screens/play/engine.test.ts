import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LevelChart } from '../../types';
import { PlayEngine, type EngineCallbacks, type EngineState, type PracticeState } from './engine';
import { snapRate } from './rates';
import type { Transport } from './transport';

/** Scriptable transport: time only moves when the test says so. */
class FakeTransport implements Transport {
  time = 0;
  playing = false;
  rate = 1;
  rates: number[] | null = [0.5, 0.75, 1];
  pitchPreserved = true;
  duration = 60;
  stalled = false;
  leadIn = false;
  log: string[] = [];
  ended: (() => void) | null = null;
  now() {
    return this.time;
  }
  play(at?: number) {
    this.log.push(`play:${at}`);
    if (at !== undefined) this.time = at;
    this.playing = true;
  }
  pause() {
    this.log.push('pause');
    this.playing = false;
  }
  seek(t: number) {
    this.log.push(`seek:${t}`);
    this.time = t;
  }
  setRate(r: number) {
    this.rate = this.rates ? snapRate(r, this.rates) : r;
    return this.rate;
  }
  onEnded(cb: () => void) {
    this.ended = cb;
    return () => {
      this.ended = null;
    };
  }
  setVolume() {}
  dispose() {
    this.log.push('dispose');
  }
}

const level: LevelChart = {
  difficulty: 'beginner',
  chords: [
    { time: 1, duration: 4, chord: 'C' },
    { time: 5, duration: 4, chord: 'G' },
  ],
  strums: [
    { time: 1, chord: 'C', isChange: true },
    { time: 5, chord: 'G', isChange: true },
    { time: 20, chord: 'G', isChange: false },
  ],
};

let wall = 0;
let nextFrame: ((t: number) => void) | null = null;

beforeEach(() => {
  wall = 1000;
  nextFrame = null;
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => {
    nextFrame = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.spyOn(performance, 'now').mockImplementation(() => wall);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Advance the wall clock by `ms` in 50 ms frames (song time moves with `songPerMs` when the transport plays). */
function run(t: FakeTransport, ms: number, songPerMs = 0) {
  for (let left = ms; left > 0; left -= 50) {
    const dt = Math.min(50, left);
    wall += dt;
    if (t.playing && !t.stalled) t.time += dt * songPerMs;
    nextFrame?.(wall);
  }
}

function setup(t: FakeTransport) {
  const states: EngineState[] = [];
  const counts: (number | null)[] = [];
  const practice: PracticeState[] = [];
  let finished = 0;
  const callbacks: EngineCallbacks = {
    onState: (s) => states.push(s),
    onHud: () => undefined,
    onJudgement: () => undefined,
    onCountdown: (d) => counts.push(d),
    onPractice: (p) => practice.push(p),
    onFinish: () => finished++,
  };
  const engine = new PlayEngine({
    transport: t,
    level,
    beats: [],
    bpm: 120,
    duration: t.duration,
    canvas: null,
    root: { style: { setProperty: () => undefined } } as unknown as HTMLElement,
    colorBlind: false,
    reducedMotion: true,
    theme: 'neon',
    latencyOffsetMs: 0,
    callbacks,
  });
  return { engine, states, counts, practice, finished: () => finished };
}

describe('PlayEngine with a video transport (no lead-in)', () => {
  it('holds the video at 0 for a wall-clock 3-2-1, then plays', () => {
    const t = new FakeTransport();
    const { engine, states, counts } = setup(t);
    engine.start();
    expect(t.log).toEqual(['pause', 'seek:0']);
    expect(engine.currentState).toBe('countin');
    run(t, 1500);
    expect(engine.currentState).toBe('countin');
    expect(counts).toEqual([3, 2]);
    run(t, 1600);
    expect(t.log).toContain('play:0');
    expect(engine.currentState).toBe('playing');
    expect(states).toEqual(['playing']);
    engine.dispose();
    expect(t.log.at(-1)).toBe('dispose');
  });

  it('freezes on a stall (ad / buffering), then counts back in from where it froze', () => {
    const t = new FakeTransport();
    const { engine, states } = setup(t);
    engine.start();
    run(t, 3100);
    run(t, 2000, 0.001); // 2 s of song
    expect(t.time).toBeCloseTo(2, 1);
    t.stalled = true;
    run(t, 200);
    expect(engine.currentState).toBe('playing'); // grace period
    run(t, 300);
    expect(engine.currentState).toBe('waiting');
    // The ad plays for a while; the video keeps "playing", the game stays frozen.
    run(t, 5000);
    expect(engine.currentState).toBe('waiting');
    expect(t.log.filter((l) => l === 'pause')).toHaveLength(1); // only the initial hold
    // Content is back (it moved on a little): hold it and count back in.
    t.stalled = false;
    t.time = 2.4;
    run(t, 50);
    expect(engine.currentState).toBe('resuming');
    expect(t.log.at(-1)).toBe('pause');
    run(t, 2050);
    expect(engine.currentState).toBe('playing');
    const resumedAt = Number(t.log.at(-1)?.split(':')[1]);
    expect(resumedAt).toBeCloseTo(2, 1);
    expect(states).toEqual(['playing', 'waiting', 'resuming', 'playing']);
    engine.dispose();
  });

  it('pausing while waiting keeps the frozen position', () => {
    const t = new FakeTransport();
    const { engine } = setup(t);
    engine.start();
    run(t, 3100);
    run(t, 1000, 0.001);
    t.stalled = true;
    run(t, 600);
    expect(engine.currentState).toBe('waiting');
    const frozen = t.time;
    engine.pause();
    expect(engine.currentState).toBe('paused');
    t.stalled = false;
    t.time = 9;
    engine.resume();
    run(t, 3100);
    expect(engine.currentState).toBe('playing');
    expect(t.log.at(-1)).toBe(`play:${frozen}`);
    engine.dispose();
  });

  it('finishes when the video ends', () => {
    const t = new FakeTransport();
    const { engine, finished } = setup(t);
    engine.start();
    run(t, 3100);
    t.ended?.();
    expect(engine.currentState).toBe('finished');
    expect(finished()).toBe(1);
    engine.dispose();
  });

  it('stage 4: exposes and switches the backing track; songs without one report track null', () => {
    const plain = new FakeTransport();
    const a = setup(plain);
    expect(a.engine.practiceState().track).toBeNull();
    a.engine.setTrack('original'); // no-op
    expect(a.practice).toHaveLength(0);
    a.engine.dispose();

    class BackingTransport extends FakeTransport {
      hasBacking = true;
      track: 'backing' | 'original' = 'backing';
      setTrack(tr: 'backing' | 'original') {
        this.track = tr;
        this.log.push(`track:${tr}`);
      }
    }
    const t = new BackingTransport();
    const { engine, practice } = setup(t);
    expect(engine.practiceState().track).toBe('backing');
    engine.setTrack('original');
    expect(t.log).toContain('track:original');
    expect(practice.at(-1)).toMatchObject({ track: 'original', practice: false });
    engine.dispose();
  });

  it('snaps practice speed to the transport and shows the real rate', () => {
    const t = new FakeTransport();
    const { engine, practice } = setup(t);
    expect(engine.practiceState()).toMatchObject({ speed: 1, rates: [0.5, 0.75, 1], pitchPreserved: true, practice: false });
    engine.setSpeed(0.85);
    expect(practice.at(-1)).toMatchObject({ speed: 0.75, practice: true });
    engine.stepSpeed(-1);
    expect(practice.at(-1)?.speed).toBe(0.5);
    engine.stepSpeed(1);
    engine.stepSpeed(1);
    expect(engine.getSpeed()).toBe(1);
    engine.dispose();
  });

  it('loops by seeking the transport (once per pass)', () => {
    const t = new FakeTransport();
    const { engine } = setup(t);
    engine.start();
    run(t, 3100);
    run(t, 3000, 0.001); // t ≈ 3
    engine.setLoopA();
    run(t, 3000, 0.001); // t ≈ 6
    engine.setLoopB();
    const seeksBefore = t.log.filter((l) => l.startsWith('seek:')).length;
    run(t, 100, 0.001);
    t.time = 6.5; // past B
    run(t, 50);
    run(t, 50);
    const seeks = t.log.filter((l) => l.startsWith('seek:'));
    expect(seeks.length).toBe(seeksBefore + 1);
    expect(Number(seeks.at(-1)!.split(':')[1])).toBeCloseTo(2, 1); // A - 1 s lead-in
    engine.dispose();
  });
});

describe('PlayEngine with a lead-in transport (Web Audio)', () => {
  it('starts the transport at -3 s so the count-in runs on the song clock', () => {
    const t = new FakeTransport();
    t.leadIn = true;
    t.rates = null;
    const { engine } = setup(t);
    engine.start();
    expect(t.log).toEqual(['play:-3']);
    run(t, 3100, 0.001);
    expect(engine.currentState).toBe('playing');
    engine.dispose();
  });
});

describe('PlayEngine input sources (stage 3)', () => {
  function setupWithCallouts(t: FakeTransport) {
    const callouts: { strum: string; change: string | null }[] = [];
    let summary: import('../../types').ScoreSummary | null = null;
    const engine = new PlayEngine({
      transport: t,
      level,
      beats: [],
      bpm: 120,
      duration: t.duration,
      canvas: null,
      root: { style: { setProperty: () => undefined } } as unknown as HTMLElement,
      colorBlind: false,
      reducedMotion: true,
      theme: 'neon',
      latencyOffsetMs: 0,
      callbacks: {
        onState: () => undefined,
        onHud: () => undefined,
        onJudgement: (_j, c) => callouts.push(c),
        onCountdown: () => undefined,
        onPractice: () => undefined,
        onFinish: (s) => {
          summary = s;
        },
      },
    });
    return { engine, callouts, summary: () => summary };
  }

  it('passes chordOk from an attached source to the matcher (wrong chord = WRONG CHORD, capped at Good)', () => {
    const t = new FakeTransport();
    const { engine, callouts, summary } = setupWithCallouts(t);
    let emit: ((time: number, ok?: boolean) => void) | null = null;
    const src = {
      start() {},
      stop() {},
      onStrum(cb: (time: number, ok?: boolean) => void) {
        emit = cb;
        return () => {
          emit = null;
        };
      },
    };
    const detach = engine.attachInput(src);
    engine.start();
    run(t, 3100);
    emit!(1.0, false); // right on time, wrong chord
    expect(callouts.at(-1)).toEqual({ strum: 'GOOD', change: 'WRONG CHORD' });
    emit!(5.02, true);
    expect(callouts.at(-1)).toEqual({ strum: 'PERFECT', change: 'CLEAN CHANGE!' });
    detach();
    expect(emit).toBeNull();
    t.ended?.();
    expect(summary()?.changes.chordChecked).toBe(true);
    engine.dispose();
  });

  it('exposes an input clock (song time, rate, latency, accepting)', () => {
    const t = new FakeTransport();
    const { engine } = setupWithCallouts(t);
    expect(engine.inputClock.accepting()).toBe(true); // count-in accepts strums
    engine.start();
    run(t, 3100);
    t.time = 4.5;
    expect(engine.inputClock.songNow()).toBe(4.5);
    expect(engine.inputClock.rate()).toBe(1);
    engine.setLatency(-40);
    expect(engine.inputClock.latencyMs()).toBe(-40);
    engine.pause();
    expect(engine.inputClock.accepting()).toBe(false);
    expect(engine.goodWindow).toBeCloseTo(0.3);
    engine.dispose();
  });
});
