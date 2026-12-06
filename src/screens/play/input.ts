/**
 * Input sources for the play engine (CONTRACTS.md, stage 3).
 *
 * An InputSource turns "the player strummed" into a SONG time (latency already
 * applied) plus, when it can tell, whether the right chord was played:
 *
 *   - TapInput: keys (Space / Enter), gamepad A and the on-screen STRUM button.
 *     Timing only: `chordOk` is always undefined. Unchanged from stages 1–2.
 *   - MicInputSource: the guitar heard through the microphone (`src/mic` via
 *     `micBridge`). `chordOk` comes from the mic's chord matcher, which asks us
 *     for the chord the level expects at that moment.
 *
 * ## Time mapping (mic)
 *
 * A mic strum is stamped `ctxTime`: seconds on the MIC's AudioContext clock
 * (`currentTime` domain) at the onset. To turn it into song time we measure how
 * long ago that was and walk back from the engine's current song time:
 *
 *   songTime = songNow − age · rate + latencyOffsetMs/1000 · rate
 *
 * `age` comes from one of two paths:
 *   1. Same clock (Web Audio transport and the mic share one AudioContext):
 *      age = ctx.currentTime − ctxTime. Exact: the transport's `now()` is
 *      computed from that same `currentTime` reading (SongClock).
 *   2. Different clocks (YouTube transport — its song time comes from
 *      VideoClock, which runs on performance.now() — or a mic with its own
 *      AudioContext): the mic clock is aligned to performance.now() by
 *      CtxPerfMap (sampled every 25 ms), then
 *      age = (performance.now() − perfAt(ctxTime)) / 1000, and songNow is read
 *      from the transport at that same performance.now().
 *
 * `latencyOffsetMs` comes from calibration (tutorial): clicks are scheduled on
 * the shared AudioContext and the player strums on what they HEAR (click time +
 * outputLatency), so the calibrated value is the input path only (mic + detector).
 * Song time from the transport is already "what the player hears", so the two
 * cancel. YouTube's VideoClock reports the player's media time, which may sit a
 * few tens of ms off the Web Audio model; nudge Settings → Latency offset if a
 * video feels consistently early/late (README).
 */
import type { ChordEvent, ChordLabel, LevelChart } from '../../types';
import { subscribePad, type PadIntent } from '../../ui/gamepad';
import { applyLatency, chordWindowAt, inputSongTime, lastIndexAtOrBefore } from './timing';

/** `songTime`: latency-corrected song seconds. `chordOk`: undefined = not checked (tap). */
export type StrumCallback = (songTime: number, chordOk?: boolean) => void;

export interface InputSource {
  start(): void;
  stop(): void;
  onStrum(cb: StrumCallback): () => void;
}

/** What a source needs from the engine to time-stamp strums. */
export interface InputClock {
  /** Song time the player hears right now (negative during the count-in). */
  songNow(): number;
  /** Song seconds per real second (practice speed). */
  rate(): number;
  /** Calibrated offset in ms, ADDED to input timestamps (Settings contract). */
  latencyMs(): number;
  /** True while strums count (playing / count-in). */
  accepting(): boolean;
}

class Emitter {
  private readonly cbs = new Set<StrumCallback>();
  on(cb: StrumCallback): () => void {
    this.cbs.add(cb);
    return () => this.cbs.delete(cb);
  }
  emit(t: number, ok?: boolean): void {
    for (const cb of [...this.cbs]) cb(t, ok);
  }
}

// ---------------------------------------------------------------------------
// Tap

type Listenable = Pick<Window, 'addEventListener' | 'removeEventListener'>;

export interface TapInputOptions {
  clock: InputClock;
  /** Extra guard: e.g. a dialog owns the keys. */
  blocked?: () => boolean;
  /** Where key events come from (default `window`). */
  target?: Listenable;
  /** Gamepad subscription (default `subscribePad`). */
  pad?: (cb: (i: PadIntent) => void) => () => void;
  /** performance.now() (tests). */
  now?: () => number;
}

/** Keys / gamepad / touch. Behaviour identical to stages 1–2; chordOk is always undefined. */
export class TapInput implements InputSource {
  private readonly o: TapInputOptions;
  private readonly out = new Emitter();
  private off: (() => void) | null = null;

  constructor(o: TapInputOptions) {
    this.o = o;
  }

  start(): void {
    if (this.off) return;
    const target = this.o.target ?? (typeof window !== 'undefined' ? window : null);
    const onKey = (e: KeyboardEvent) => {
      if (this.o.blocked?.()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ' || e.key === 'Enter' || e.code === 'Space') {
        if (!this.o.clock.accepting()) return;
        e.preventDefault();
        if (!e.repeat) this.fire(e.timeStamp);
      }
    };
    target?.addEventListener('keydown', onKey as EventListener);
    const unsubPad = (this.o.pad ?? subscribePad)((i) => {
      if (i === 'confirm') this.pointer();
    });
    this.off = () => {
      target?.removeEventListener('keydown', onKey as EventListener);
      unsubPad();
    };
  }

  stop(): void {
    this.off?.();
    this.off = null;
  }

  onStrum(cb: StrumCallback): () => void {
    return this.out.on(cb);
  }

  /** On-screen STRUM button (or a gamepad press). `eventTimeStamp` = DOM event.timeStamp. */
  pointer(eventTimeStamp?: number): void {
    if (this.o.blocked?.() || !this.o.clock.accepting()) return;
    this.fire(eventTimeStamp);
  }

  private fire(eventTimeStamp?: number): void {
    const c = this.o.clock;
    const rate = c.rate();
    const now = this.o.now ?? (() => performance.now());
    const raw = inputSongTime(c.songNow(), now(), eventTimeStamp, rate);
    this.out.emit(applyLatency(raw, c.latencyMs(), rate), undefined);
  }
}

// ---------------------------------------------------------------------------
// Clock alignment (pure)

/**
 * Aligns an AudioContext clock with performance.now().
 *
 * `currentTime` only advances once per render quantum, so a reading LAGS the
 * true context time by up to one block: `ctxTime·1000 − perfMs` is at most the
 * true offset, and equals it right after an update. We keep the maximum over a
 * sliding window (default 2 s; the two clocks drift by ppm, so that's plenty).
 */
export class CtxPerfMap {
  private samples: { off: number; at: number }[] = [];
  private best = Number.NaN;

  constructor(private readonly windowMs = 2000) {}

  /** `ctxTime` = ctx.currentTime (s), `perfMs` = performance.now() read right after it. */
  sample(ctxTime: number, perfMs: number): void {
    if (!Number.isFinite(ctxTime) || !Number.isFinite(perfMs)) return;
    this.samples.push({ off: ctxTime * 1000 - perfMs, at: perfMs });
    const cutoff = perfMs - this.windowMs;
    while (this.samples.length > 1 && this.samples[0].at < cutoff) this.samples.shift();
    let m = -Infinity;
    for (const s of this.samples) if (s.off > m) m = s.off;
    this.best = m;
  }

  get ready(): boolean {
    return Number.isFinite(this.best);
  }

  /** ctxTime·1000 − perfMs (ms). NaN until the first sample. */
  offsetMs(): number {
    return this.best;
  }

  /** performance.now() timestamp of a context time. */
  perfAt(ctxTime: number): number {
    return ctxTime * 1000 - this.best;
  }

  /** Context time (s) of a performance.now() timestamp. */
  ctxAt(perfMs: number): number {
    return (perfMs + this.best) / 1000;
  }
}

/** Song time of an event `ageSec` real seconds ago, given the song time now. */
export function songTimeAgo(songNow: number, ageSec: number, rate: number): number {
  return songNow - ageSec * rate;
}

/** Same AudioContext for mic and transport: exact age from one clock. */
export function songTimeSameCtx(eventCtxTime: number, ctxNow: number, songNow: number, rate: number): number {
  return songTimeAgo(songNow, ctxNow - eventCtxTime, rate);
}

/** Different clocks: the event's performance.now() timestamp vs. now. */
export function songTimeAtPerf(eventPerfMs: number, perfNow: number, songNow: number, rate: number): number {
  return songTimeAgo(songNow, (perfNow - eventPerfMs) / 1000, rate);
}

// ---------------------------------------------------------------------------
// Expected chord (pure)

/** Chord lookup over a level (built once per run). */
export class ExpectedChords {
  private readonly strumTimes: number[];
  private readonly chordTimes: number[];

  constructor(
    private readonly level: Pick<LevelChart, 'chords' | 'strums'>,
    /** Good window half-width (s): a strum this close to a target is meant for it. */
    private readonly window: number,
  ) {
    this.strumTimes = level.strums.map((s) => s.time);
    this.chordTimes = level.chords.map((c: ChordEvent) => c.time);
  }

  /**
   * The chord the player should be playing at song time `t`: the nearest strum
   * target's chord if one is within the window (so an early strum on a change
   * is checked against the NEW chord), else the chord sounding at `t`, else null.
   */
  at(t: number): ChordLabel | null {
    if (!Number.isFinite(t)) return null;
    const i = lastIndexAtOrBefore(this.strumTimes, t);
    let best = -1;
    let bestAbs = Infinity;
    for (const j of [i, i + 1]) {
      if (j < 0 || j >= this.strumTimes.length) continue;
      const a = Math.abs(this.strumTimes[j] - t);
      if (a <= this.window + 1e-9 && a < bestAbs) {
        best = j;
        bestAbs = a;
      }
    }
    if (best >= 0) {
      const c = this.level.strums[best].chord;
      return c && c !== 'N' ? c : null;
    }
    const w = chordWindowAt(this.level.chords, this.chordTimes, t);
    return w.current && w.current.chord !== 'N' ? w.current.chord : null;
  }
}

// ---------------------------------------------------------------------------
// Sensitivity (pure)

/** Mic RMS (0..1) a strum must reach to count, for a sensitivity 0..1 (1 = most sensitive). */
export function minLevelFor(sensitivity: number): number {
  const s = Math.min(1, Math.max(0, Number.isFinite(sensitivity) ? sensitivity : 0.6));
  return 0.002 + 0.03 * (1 - s) * (1 - s);
}

/**
 * `Strum.strength` is 0..1 loudness on the same −60…0 dBFS scale as the meter
 * (src/mic analyzer), so the gate compares it against the meter position of
 * `minLevelFor(sensitivity)`.
 */
export function passesSensitivity(strength: number, sensitivity: number): boolean {
  if (!Number.isFinite(strength)) return true;
  return strength >= levelToMeter(minLevelFor(sensitivity));
}

/** RMS → 0..1 meter position (−60 dBFS … 0 dBFS). */
export function levelToMeter(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

// ---------------------------------------------------------------------------
// Mic

/** Shape of a strum from `src/mic` (`Strum` in CONTRACTS.md). */
export interface MicStrum {
  /** Onset time, mic AudioContext seconds (`currentTime` domain). */
  ctxTime: number;
  strength: number;
  chord: ChordLabel;
  chordOk?: boolean;
  confidence: number;
}

/** The parts of `MicInput` this file needs. */
export interface MicLike {
  readonly ctx: { readonly currentTime: number };
  level(): number;
  onStrum(cb: (s: MicStrum) => void): () => void;
  setExpectedChordProvider(fn: (ctxTime: number) => ChordLabel | null): void;
}

export interface MicInputSourceOptions {
  mic: MicLike;
  clock: InputClock;
  level: Pick<LevelChart, 'chords' | 'strums'>;
  /** Good window half-width (s) of the level's difficulty. */
  goodWindow: number;
  /** AudioContext the transport's song clock runs on (Web Audio transport), or null (YouTube). */
  transportCtx?: { readonly currentTime: number } | null;
  /** 0..1 (Settings.micSensitivity). Strums quieter than `minLevelFor()` (`Strum.strength` on the meter scale) are ignored. */
  sensitivity?: number;
  /** Strums older than this (s) when they arrive are dropped (tab hiccup). Default 1.5. */
  maxAgeSec?: number;
  /** performance.now() (tests). */
  now?: () => number;
  /** Clock sampling (tests pass a manual one). Default setInterval 25 ms. */
  every?: (fn: () => void, ms: number) => () => void;
  /** Every strum the mic heard (also ignored ones): HUD "hearing G" chip. */
  onHeard?: (s: MicStrum, counted: boolean) => void;
}

const defaultEvery = (fn: () => void, ms: number) => {
  const id = setInterval(fn, ms);
  return () => clearInterval(id);
};

export class MicInputSource implements InputSource {
  private readonly o: MicInputSourceOptions;
  private readonly out = new Emitter();
  private readonly expected: ExpectedChords;
  private readonly map = new CtxPerfMap();
  private readonly sameCtx: boolean;
  private off: (() => void) | null = null;

  constructor(o: MicInputSourceOptions) {
    this.o = o;
    this.expected = new ExpectedChords(o.level, o.goodWindow);
    this.sameCtx = !!o.transportCtx && o.transportCtx === o.mic.ctx;
  }

  private perfNow(): number {
    return (this.o.now ?? (() => performance.now()))();
  }

  private sampleClock(): void {
    this.map.sample(this.o.mic.ctx.currentTime, this.perfNow());
  }

  start(): void {
    if (this.off) return;
    const { mic } = this.o;
    this.sampleClock();
    const stopSampling = this.sameCtx ? () => undefined : (this.o.every ?? defaultEvery)(() => this.sampleClock(), 25);
    mic.setExpectedChordProvider((ctxTime) => {
      const t = this.songTimeOf(ctxTime);
      return t === null ? null : this.expected.at(t);
    });
    const unsub = mic.onStrum((s) => this.handle(s));
    this.off = () => {
      stopSampling();
      unsub();
      mic.setExpectedChordProvider(() => null);
    };
  }

  stop(): void {
    this.off?.();
    this.off = null;
  }

  onStrum(cb: StrumCallback): () => void {
    return this.out.on(cb);
  }

  /**
   * Latency-corrected song time of a mic-clock timestamp, or null when it is
   * too old to trust. See the file header for the two paths.
   */
  songTimeOf(ctxTime: number): number | null {
    const c = this.o.clock;
    const rate = c.rate();
    let age: number;
    let raw: number;
    if (this.sameCtx) {
      const ctxNow = this.o.mic.ctx.currentTime;
      age = ctxNow - ctxTime;
      raw = songTimeSameCtx(ctxTime, ctxNow, c.songNow(), rate);
    } else {
      this.sampleClock();
      const perfNow = this.perfNow();
      const at = this.map.perfAt(ctxTime);
      age = (perfNow - at) / 1000;
      raw = songTimeAtPerf(at, perfNow, c.songNow(), rate);
    }
    if (!Number.isFinite(raw) || age > (this.o.maxAgeSec ?? 1.5) || age < -0.25) return null;
    return applyLatency(raw, c.latencyMs(), rate);
  }

  private handle(s: MicStrum): void {
    const loudEnough = passesSensitivity(s.strength, this.o.sensitivity ?? 0.6);
    const accepting = this.o.clock.accepting();
    const t = accepting && loudEnough ? this.songTimeOf(s.ctxTime) : null;
    this.o.onHeard?.(s, t !== null);
    if (t !== null) this.out.emit(t, s.chordOk);
  }
}
